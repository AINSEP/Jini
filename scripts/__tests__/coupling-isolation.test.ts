/** Coupling audit findings 1–2: protect public source closures using the existing graph owner. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { auditSubpathIsolation, type SubpathIsolationAudit } from '../check-subpath-isolation.js';
import { extractImports } from '../lib/walk-imports.js';
import { checkPackageLayers } from '../check-package-layers.js';
import { checkEngineBoundaries } from '../check-engine-boundaries.js';
import { createHardwiringInspector } from '../../packages/devops/src/checks/hardwiring.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
let audit: SubpathIsolationAudit;
// One AST import-closure pass over every package entry in the repository: ~13s on an idle machine,
// well past Vitest's 10s hook default under CI or a parallel workspace test run.
beforeAll(() => { audit = auditSubpathIsolation({ repoRoot }); }, 120_000);

describe('platform OS helper import isolation', () => {
  // Every import here is a narrow core leaf, never the primitives or text barrel.
  const core = (name: string) => `packages/core/src/${name}.ts`;
  const platform = (name: string) => `packages/platform/src/${name}.ts`;
  // 5f12a2970 moved command planning down into Core's runtime contracts; its one helper is trim-chars.
  const commandFiles = [core('contracts/runtime/command'), core('primitives/trim-chars'), platform('command')];
  // line-tail has no imports; the probe and proxy owners use nothing else from core's text helpers.
  const lineTail = core('text/line-tail');
  const processFiles = [
    ...commandFiles,
    lineTail,
    core('primitives/errors'),
    // 9a2bcb954 made the logger describe errors via model-facing-tool-errors, which labels ToolInputError.
    core('primitives/logger'),
    // It takes that class from its leaf file, so the tool registry and its input helpers stay out.
    ...['model-facing-tool-errors', 'tool-input-errors'].map(core),
    // df0b3c89f made tool-input-errors mask the values it quotes: the redactor and its pure rule files.
    // The streaming redactor and the redaction barrel stay out.
    ...['redact', 'redaction-collectors', 'redaction-escaped', 'redaction-exact-secrets', 'redaction-label-names',
      'redaction-labels', 'redaction-patterns', 'redaction-spans', 'private-key-shape', 'secret-shapes',
      'text/escape'].map(core),
    // 3aa80e610d moved the bracket walk out of the label rules into its own rule file: it loads only the
    // redaction patterns and a type.
    core('redaction-containers'),
    // The redactor's payment-card rule file: it loads only other redaction rule files.
    core('redaction-cards'),
    // 5f12a2970 added the process runtime contract (pure process-tree helpers, no imports).
    core('contracts/runtime/process'),
    // 8f3093376 added the named error idioms (no imports), used by child-stop.
    core('errors/idioms'),
    // ddc1e606b added the keyed provider registry (no imports), used by the launched-child registry.
    core('provider-registry'),
    // de09c6ed1 split process.ts into probe and footprint siblings.
    ...['process', 'shell', 'windows-system-tools', 'process-probes', 'process-darwin-footprint'].map(platform),
    // ba9bfd620 added child-stop and parent-watchdog; neither loads a process, file or network module.
    platform('process/child-stop'),
    platform('process/parent-watchdog'),
    // 96a4f578a added the launched-child registry (node:os signal constants only).
    platform('process/registry'),
    // These spawn child processes: the process entry is the spawn owner and re-exports them.
    platform('process/bounded'), // added by ea1ecc1702; spawns, as part of the spawn owner.
    platform('process/launch'), // added by 96a4f578a3; spawns, as part of the spawn owner.
    platform('process/tree'), // added by ba9bfd6204; spawns, as part of the spawn owner.
    platform('shell-bytes'), // added by 27aa30ce7c; spawns, re-exported by the shell spawn owner.
    platform('process/native-program'), // native program provider; spawns through process/bounded.
    // Restart policy for a caller-owned helper, re-exported by the process entry. It loads only core leaves
    // already listed above: the host's ports start, time and schedule the child.
    platform('process/helper-supervisor'),
    platform('process/engine-state'),
    // The process entry owns launch directory cleanup. Its boot and errno probes are leaf modules.
    platform('core/launch-temp'),
    platform('core/linux-boot-identity'),
    platform('fs/errno'),
  ];
  const owners: Record<string, string[]> = {
    command: commandFiles,
    process: processFiles,
    'proxy-env': [platform('proxy-env'), lineTail],
    // shell-bytes (27aa30ce7c) spawns: the shell entry is the spawn owner and re-exports it.
    shell: [platform('shell'), platform('shell-bytes')],
  };
  it.each(['command', 'process', 'toolchain', 'proxy-env', 'shell', 'child-environment'])('%s reaches only its existing OS owners', name => {
    const entry = audit.closures.find(closure => closure.package === '@jini-ai/platform' && closure.subpath === `./${name}`);
    // Exact closure checks catch indirect barrel loads, including services without external deps.
    const files = owners[name] ?? [platform(name)];
    expect(entry?.files).toEqual([...new Set(files)].sort());
    // Core reuse is intentional (d62cf2a9f); Undici, drivers and renderer SDKs remain excluded.
    // Before the lookup moved out of launch.ts, the process closure had this exception:
    // process also names tsx (96a4f578a3): launch.ts resolves it only when the default supervisor runs
    // as .ts from a source checkout. Published builds run supervisor.js and never reach it.
    // The lookup now lives in process/supervisor-source.cjs, which launch.ts loads by path on that
    // source-only branch. The published closure excludes it, and the test below pins its location.
    const dependencies = ['command', 'process', 'proxy-env'].includes(name) ? ['@jini-ai/core'] : [];
    expect(entry?.dependencies).toEqual(dependencies);
    expect(audit.findings.filter(finding => finding.package === '@jini-ai/platform'
      && finding.subpath === `./${name}` && (finding.kind === 'a' || finding.kind === 'resolution'))).toEqual([]);
  });
  it('confines launch directory ownership to direct platform helpers', () => {
    const imports = (name: string) => extractImports({ absFilePath: repoRoot + platform(name) })
      .filter(ref => !ref.typeOnly && !ref.specifier.startsWith('node:'))
      .map(ref => ref.specifier).sort();
    expect(imports('core/launch-temp')).toEqual([
      '../fs/errno.js', '../windows-system-tools.js', './linux-boot-identity.js',
    ]);
    expect(imports('core/linux-boot-identity')).toEqual([]);
    expect(imports('fs/errno')).toEqual([]);
  });
  it('keeps the tsx lookup in the checkout-only sibling of the process launcher', () => {
    const specifiers = (file: string) => extractImports({ absFilePath: `${repoRoot}packages/platform/src/process/${file}` })
      .map(ref => ref.specifier);
    expect(specifiers('supervisor-source.cjs')).toEqual(['tsx']);
    expect(specifiers('launch.ts')).not.toContain('tsx');
  });
});

describe('model-discovery policy import isolation', () => {
  it('cannot reach native process/filesystem modules or its adapter implementations', () => {
    const entry = audit.closures.find(closure => closure.package === '@jini-ai/agent-runtime' && closure.subpath === './model-discovery');
    // 8fb8073b5 moved each agent's config-file table into defs/<agent>/model-discovery.ts (data plus
    // node:path joins; reads go through injected deps.fs). Only those leaves may load, never the agent defs.
    const agentConfigs = ['aider', 'amr', 'antigravity', 'claude', 'codebuddy', 'codex', 'crush', 'cursor-agent', 'deepseek',
      'droid', 'grok-build', 'mimo', 'opencode', 'pi', 'qoder', 'qwen'].map(agent => `packages/agent-runtime/src/defs/${agent}/model-discovery.ts`);
    expect(entry?.files).toEqual([
      // 8e2e6ffc4 checks the chosen agent first: turn order, catalog place and probe clock. Of Node they load only node:async_hooks.
      'packages/agent-runtime/src/agent-turns.ts',
      'packages/agent-runtime/src/catalog-place.ts',
      'packages/agent-runtime/src/core/model-discovery-shared.ts',
      ...agentConfigs,
      'packages/agent-runtime/src/model-discovery-config-types.ts',
      'packages/agent-runtime/src/model-discovery-config.ts',
      'packages/agent-runtime/src/model-discovery-yaml.ts',
      'packages/agent-runtime/src/model-discovery.ts',
      'packages/agent-runtime/src/probe-clock.ts',
      // Picks the model a resumed session keeps. It loads only core/errors/idioms; the record is read by the injected def.
      'packages/agent-runtime/src/resumed-model.ts',
      // The barrel re-exports the harness default from this pure contract leaf.
      'packages/core/src/contracts/agents/agent-harness.ts',
      // The barrel re-exports shortAgentVersion, a pure leaf with no imports.
      'packages/core/src/contracts/agents/agent-version.ts',
      // 1945f053c moved the agent vocabulary (RuntimeSelectionError, model catalog) to core/contracts/agents.
      'packages/core/src/contracts/agents/index.ts',
      // Always on: the barrel re-exports resolveLiveChatCapability, a pure leaf with no imports.
      'packages/core/src/contracts/agents/live-chat.ts',
      // fc2b72ca7: the barrel re-exports assertMcpServerName, a pure leaf with no imports.
      'packages/core/src/contracts/agents/mcp-server-name.ts',
      'packages/core/src/contracts/agents/model-catalog.ts',
      // 1a5965e6e: the barrel re-exports personalMcpExplicitlyOff, a pure leaf with no imports.
      'packages/core/src/contracts/agents/native-tool-policy.ts',
      // The barrel re-exports isRetiredAgentId, a pure leaf with no imports.
      'packages/core/src/contracts/agents/retired.ts',
      // Model discovery measures queue, probe and cache work, without loading the runtime barrel.
      'packages/core/src/contracts/runtime/startup-timing.ts',
      'packages/core/src/errors/idioms.ts',
    ]);
    expect(entry?.dependencies).toEqual(['@jini-ai/core']);
    const runtimeImports = entry!.files.flatMap(file => extractImports({ absFilePath: fileURLToPath(new URL(file, new URL('../../', import.meta.url))) }))
      .filter(ref => !ref.typeOnly).map(ref => ref.specifier);
    expect(runtimeImports.filter(specifier => /^(?:node:)?(?:child_process|fs)(?:\/|$)/.test(specifier))).toEqual([]);
    expect(audit.findings.filter(finding => finding.package === '@jini-ai/agent-runtime'
      && finding.subpath === './model-discovery' && finding.kind === 'resolution')).toEqual([]);
    // The root keeps native composition and is allowed to load the adapters: the guard must distinguish it.
    const native = audit.closures.find(closure => closure.package === '@jini-ai/agent-runtime' && closure.subpath === '.');
    expect(native?.files).toContain('packages/agent-runtime/src/model-discovery-adapters.ts');
    expect(native?.files).toContain('packages/agent-runtime/src/model-discovery-sdk.ts');
  });
});


describe('verified shared leaves retain their existing owners', () => {
  it.each([
    ['@jini-ai/platform', './http/guarded'],
    ['@jini-ai/platform', './mail'],
    ['@jini-ai/platform', './net'],
    ['@jini-ai/platform', './web'],
    ['@jini-ai/platform', './asset-cache'],
    ['@jini-ai/devops', './source-control'],
    ['@jini-ai/devops', './static-export/failure-summary'],
  ])('%s%s crosses no domain boundary', (owner, subpath) => {
    expect(audit.findings.filter(finding => finding.package === owner
      && finding.subpath === subpath && (finding.kind === 'a' || finding.kind === 'resolution'))).toEqual([]);
  });

  it('only the web entry reaches HTML-to-Markdown peers, parse5 only its declared HTML entries; the root and asset cache retain lazy Undici access', () => {
    const htmlPeers = ['parse5', 'hast-util-from-parse5', 'hast-util-to-mdast', 'mdast-util-to-markdown', 'mdast-util-gfm-table'].sort();
    // af2389793 added pure HTML email-template renders on parse5 (named in the peer's optionalPeers note);
    // their tool registrations and the web_fetch registrations run those parsers, so they reach it too.
    const parse5Entries = ['./mail/email-template', './mail/email-template-operations', './mail/email-template-tool-registrations',
      './web/tool-registrations'];
    const platform = audit.closures.filter(closure => closure.package === '@jini-ai/platform');
    for (const closure of platform) {
      const expected = closure.subpath === './web' ? htmlPeers : parse5Entries.includes(closure.subpath) ? ['parse5'] : [];
      expect(closure.dependencies.filter(name => htmlPeers.includes(name)).sort(), closure.subpath).toEqual(expected);
    }
    expect(platform.find(closure => closure.subpath === '.')?.dependencies).toContain('undici');
    expect(platform.find(closure => closure.subpath === './asset-cache')?.dependencies).toEqual(['@jini-ai/core', 'undici']);
  });

  it('clears platform and infra subset dependency findings without weakening the guard', () => {
    expect(audit.findings.filter(finding => ['@jini-ai/platform', '@jini-ai/infra'].includes(finding.package)
      && finding.rule === 'SI-dependency')).toEqual([]);
    const outbox = audit.closures.find(closure => closure.package === '@jini-ai/infra' && closure.subpath === './events/outbox');
    expect(outbox?.dependencies).toEqual(['@jini-ai/core']);
    expect(outbox?.files.some(file => file.startsWith('packages/db/'))).toBe(false);
  });
});

describe('re-verify dependency and state regressions', () => {
  // Whole-repo boundary and layer scans (17s and 6s under load), past Vitest's 5s default.
  it('keeps standalone plugin tooling on package public entries', async () => {
    expect((await checkEngineBoundaries({ repoRoot })).filter(finding => finding.rule === 'R2-deep-path'
      && finding.file.startsWith('packages/plugin-'))).toEqual([]);
  }, 120_000);

  // 980ccb89b: SecretInput keeps ui-kit's markup without importing it, so ui-kit became a test-only
  // devDependency. Pin that: no production closure of @jini-ai/ui may load it, and no layer finding.
  it('keeps the ui → ui-kit edge test-only: a devDependency no production entry reaches', () => {
    expect(checkPackageLayers({ repoRoot }, { injection: false }).filter(finding => finding.file.startsWith('packages/ui/')
      && finding.reason.startsWith('ui → @jini-ai/ui-kit'))).toEqual([]);
    expect(audit.findings.filter(finding => finding.package === '@jini-ai/ui'
      && finding.rule === 'SI-dependency')).toEqual([]);
    expect(audit.closures.filter(closure => closure.package === '@jini-ai/ui'
      && closure.dependencies.includes('@jini-ai/ui-kit')).map(closure => closure.subpath)).toEqual([]);
    const pkg = JSON.parse(readFileSync(new URL('../../packages/ui/package.json', import.meta.url), 'utf8'));
    expect(pkg.devDependencies['@jini-ai/ui-kit']).toBe('workspace:^');
    expect(pkg.dependencies['@jini-ai/ui-kit']).toBeUndefined();
    expect(pkg.peerDependencies?.['@jini-ai/ui-kit']).toBeUndefined();
  }, 120_000);

  it.each([
    'packages/devops/src/static-export/css-urls.ts',
    'packages/provider-plugins/src/payments-stripe/webhook.ts',
  ])('%s owns no mutable module state', file => {
    const source = readFileSync(new URL(file, new URL('../../', import.meta.url)), 'utf8');
    const inspector = createHardwiringInspector({ compiler: ts });
    expect(inspector.inspect({ file, source, mode: 'jini', server: true })
      .filter(finding => finding.rule === 'HW3-module-state')).toEqual([]);
  });
});

describe('commerce shared value and input owners', () => {
  it('shares money and strict tool inputs without crossing catalog/payment domains', () => {
    expect(audit.findings.filter(finding => finding.package === '@jini-ai/commerce'
      && finding.rule === 'SI-domain')).toEqual([]);
    const catalog = audit.closures.find(closure => closure.package === '@jini-ai/commerce' && closure.subpath === './tools');
    expect(catalog?.files).toContain('packages/commerce/src/core/tool-input.ts');
    expect(catalog?.files).not.toContain('packages/commerce/src/payments/tools/catalog.ts');
  });
});
