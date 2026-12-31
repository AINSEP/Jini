import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildCodexArgs,
  codexAgentDef,
  codexNeedsDangerFullAccessSandbox,
  parseCodexDebugModels,
  unionModelReasoningOptions,
} from '../codex/index.js';
import { cliOutputDiscoveryDeps, discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';

describe('codexAgentDef shape', () => {
  it('declares the expected identity and transport fields', () => {
    expect(codexAgentDef.id).toBe('codex');
    expect('automaticPluginGuidance' in codexAgentDef).toBe(false);
    expect(codexAgentDef.bin).toBe('codex');
    expect(codexAgentDef.promptViaStdin).toBe(true);
    expect(codexAgentDef.systemPromptDelivery).toEqual({ strategy: 'config-override', flag: '-c', key: 'developer_instructions' });
    expect(codexAgentDef.resumesSessionViaCli).toBe(true);
    expect(codexAgentDef.capturesSessionIdFromStream).toBe(true);
    expect(codexAgentDef.streamFormat).toBe('json-event-stream');
    expect(codexAgentDef.eventParser).toBe('codex');
    // Codex gets the caller's external MCP servers via a relocated, run-scoped CODEX_HOME carrying
    // a `[mcp_servers.jini]` TOML table — see `@jini-ai/daemon`'s `agent-executor.ts`
    // (`buildMcpBridgeDelivery`'s `'codex-toml'` case, `prepareCodexHomeForRun`), which dispatches
    // on this declared strategy alone, never on `def.id`.
    expect(codexAgentDef.externalMcpInjection).toBe('codex-toml');
    expect(codexAgentDef.listModels).toEqual({ args: ['debug', 'models'], parse: parseCodexDebugModels, timeoutMs: 5000 });
    expect(codexAgentDef.authProbe).toEqual({ args: ['login', 'status'], timeoutMs: 5000 });
    expect(codexAgentDef.reasoningOptions?.map((r) => r.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(codexAgentDef.reasoningOptions?.map((r) => r.label)).toEqual(['Low', 'Medium', 'High', 'XHigh']);
    // `codex debug models` (0.177.3) reports `default_reasoning_level: "medium"` for current models.
    expect(codexAgentDef.defaultReasoning).toBe('medium');
  });
});

describe('codexAgentDef.discoverModels', () => {
  it('lists both Astra releases and both Sol generations the CLI catalog reports, in its order', async () => {
    const releases = [
      ['gpt-6.3-astra', 'GPT-6.3 Astra'],
      ['gpt-6.2-astra', 'GPT-6.2 Astra'],
      ['gpt-6.2-sol', 'GPT-6.2 Sol'],
      ['gpt-6.1-sol', 'GPT-6.1 Sol'],
    ];
    const stdout = JSON.stringify({ models: releases.map(([slug, display_name]) => ({ slug, display_name })) });
    const catalog = await codexAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout }) });
    expect(catalog.freshness).toBe('fresh');
    expect(catalog.models.map(({ id, label }) => [id, label])).toEqual(releases);
  });
});

describe('parseCodexDebugModels', () => {
  it('returns null for unparseable JSON', () => {
    expect(parseCodexDebugModels({ stdout: 'not json' })).toBeNull();
  });

  it('returns null for empty stdout / falsy input', () => {
    expect(parseCodexDebugModels({ stdout: '' })).toBeNull();
  });

  it('returns null when the parsed JSON is not an object', () => {
    expect(parseCodexDebugModels({ stdout: '42' })).toBeNull();
    expect(parseCodexDebugModels({ stdout: 'null' })).toBeNull();
    expect(parseCodexDebugModels({ stdout: '"a string"' })).toBeNull();
  });

  it('returns null when .models is missing or not an array', () => {
    expect(parseCodexDebugModels({ stdout: JSON.stringify({}) })).toBeNull();
    expect(parseCodexDebugModels({ stdout: JSON.stringify({ models: 'nope' }) })).toBeNull();
  });

  it('skips non-object entries in the models array', () => {
    const result = parseCodexDebugModels({ stdout: JSON.stringify({ models: [null, 42, 'str', { slug: 'gpt-5' }] }) });
    expect(result?.map((m) => m.id)).toEqual(['default', 'gpt-5']);
  });

  it('skips entries with visibility: "hidden"', () => {
    const result = parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ slug: 'gpt-5', visibility: 'hidden' }, { slug: 'gpt-5.1' }] }) }
    );
    expect(result?.map((m) => m.id)).toEqual(['default', 'gpt-5.1']);
  });

  // Regression: OpenAI's real Codex catalog spells the hidden state `hide`, not `hidden` — verified
  // live against `codex debug models` (0.153.4), where `gpt-reserve` and `codex-auto-review` both
  // carry `visibility: "hide"`, and corroborated by openai/codex PR #42874, which describes flipping
  // Astra from `hide` to `list`. Testing only `=== 'hidden'` let both internal entries render in the
  // picker. Asserting the WHOLE list, not just "gpt-reserve is absent": a filter that dropped every
  // entry would also satisfy the narrower assertion.
  it("skips entries with the catalog's real hidden literal `hide`, keeping the listed ones", () => {
    const result = parseCodexDebugModels({ stdout: JSON.stringify({
        models: [
          { slug: 'gpt-6-astra', visibility: 'list' },
          { slug: 'gpt-reserve', visibility: 'hide' },
          { slug: 'gpt-5.6-sol', visibility: 'list' },
          { slug: 'codex-auto-review', visibility: 'hide' },
        ],
      }) }
    );
    expect(result?.map((m) => m.id)).toEqual(['default', 'gpt-6-astra', 'gpt-5.6-sol']);
  });

  // Permissive on input by design: a vendor that already shipped two spellings of the same state can
  // ship a third, and the cost of over-normalizing is zero (no real catalog value is a cased or
  // padded variant of a DIFFERENT state).
  it('treats cased and padded hidden literals as hidden too', () => {
    const result = parseCodexDebugModels({ stdout: JSON.stringify({
        models: [{ slug: 'a', visibility: 'HIDE' }, { slug: 'b', visibility: '  hidden ' }, { slug: 'c' }],
      }) }
    );
    expect(result?.map((m) => m.id)).toEqual(['default', 'c']);
  });

  it('uses .id when .slug is absent, and skips an entry with neither', () => {
    const result = parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ id: 'o3' }, { display_name: 'no id here' }] }) });
    expect(result?.map((m) => m.id)).toEqual(['default', 'o3']);
  });

  it('skips entries whose id/slug trims to empty', () => {
    const result = parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ slug: '   ' }, { slug: 'gpt-5' }] }) });
    expect(result?.map((m) => m.id)).toEqual(['default', 'gpt-5']);
  });

  it('de-duplicates repeated ids, including against the synthetic default id', () => {
    const result = parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ slug: 'default' }, { slug: 'gpt-5' }, { slug: 'gpt-5' }] }) }
    );
    expect(result?.map((m) => m.id)).toEqual(['default', 'gpt-5']);
  });

  it('prefers display_name for the label, then name, then falls back to the id', () => {
    const result = parseCodexDebugModels({ stdout: JSON.stringify({
        models: [
          { slug: 'a', display_name: 'Display A' },
          { slug: 'b', name: 'Name B' },
          { slug: 'c' },
          { slug: 'd', display_name: '   ' },
          { slug: 'e', display_name: '   ', name: 'Name E' },
        ],
      }) }
    );
    expect(result).toEqual([
      { id: 'default', label: 'Default (CLI config)' },
      { id: 'a', label: 'Display A' },
      { id: 'b', label: 'Name B' },
      { id: 'c', label: 'c' },
      { id: 'd', label: 'd' },
      { id: 'e', label: 'Name E' },
    ]);
  });

  it('returns null when every model entry is filtered out (only the synthetic default would remain)', () => {
    expect(parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ visibility: 'hidden', slug: 'x' }] }) })).toBeNull();
    expect(parseCodexDebugModels({ stdout: JSON.stringify({ models: [] }) })).toBeNull();
  });
});

describe('codexNeedsDangerFullAccessSandbox', () => {
  it('returns true when CODEX_SANDBOX_MODE is "danger-full-access"', () => {
    expect(codexNeedsDangerFullAccessSandbox({  }, { platform: 'darwin', env: { CODEX_SANDBOX_MODE: 'danger-full-access' } })).toBe(true);
  });

  it('ignores CODEX_SANDBOX_MODE values other than the exact accepted string', () => {
    expect(codexNeedsDangerFullAccessSandbox({  }, { platform: 'darwin', env: { CODEX_SANDBOX_MODE: 'workspace-write' } })).toBe(false);
  });

  it('trims whitespace around CODEX_SANDBOX_MODE before comparing', () => {
    expect(codexNeedsDangerFullAccessSandbox({  }, { platform: 'darwin', env: { CODEX_SANDBOX_MODE: '  danger-full-access  ' } })).toBe(true);
  });

  it('returns true unconditionally on win32', () => {
    expect(codexNeedsDangerFullAccessSandbox({  }, { platform: 'win32', env: {} })).toBe(true);
  });

  it('returns true on linux when WSL_DISTRO_NAME is a non-empty env var (WSL detection)', () => {
    expect(codexNeedsDangerFullAccessSandbox({  }, { platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' } })).toBe(true);
  });

  it('returns false on linux when WSL_DISTRO_NAME is absent', () => {
    expect(codexNeedsDangerFullAccessSandbox({  }, { platform: 'linux', env: {} })).toBe(false);
  });

  it('returns false on linux when WSL_DISTRO_NAME is present but blank/whitespace-only', () => {
    expect(codexNeedsDangerFullAccessSandbox({  }, { platform: 'linux', env: { WSL_DISTRO_NAME: '   ' } })).toBe(false);
  });

  it('returns false on darwin with no overrides and no WSL marker', () => {
    expect(codexNeedsDangerFullAccessSandbox({  }, { platform: 'darwin', env: {} })).toBe(false);
  });

  it('defaults platform/env to the real process.platform/process.env when omitted', () => {
    // Just prove it does not throw and returns a boolean using live process state.
    expect(typeof codexNeedsDangerFullAccessSandbox({  })).toBe('boolean');
  });
});

describe('codexAgentDef.buildArgs', () => {
  const originalPlatform = process.platform;
  const originalWsl = process.env.WSL_DISTRO_NAME;
  const originalSandboxMode = process.env.CODEX_SANDBOX_MODE;

  function setPlatform(platform: NodeJS.Platform) {
    Object.defineProperty(process, 'platform', { value: platform });
  }

  afterEach(() => {
    setPlatform(originalPlatform);
    if (originalWsl === undefined) delete process.env.WSL_DISTRO_NAME;
    else process.env.WSL_DISTRO_NAME = originalWsl;
    if (originalSandboxMode === undefined) delete process.env.CODEX_SANDBOX_MODE;
    else process.env.CODEX_SANDBOX_MODE = originalSandboxMode;
  });

  it('builds a fresh (non-resume) turn with workspace-write sandbox on a non-Windows/non-WSL host', () => {
    setPlatform('darwin');
    delete process.env.WSL_DISTRO_NAME;
    delete process.env.CODEX_SANDBOX_MODE;
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { cwd: '/proj' } });
    expect(args).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'workspace-write',
      '-c',
      'sandbox_workspace_write.network_access=true',
      '-C',
      '/proj',
      '-c',
      'model_reasoning_effort="medium"',
    ]);
  });

  it('uses danger-full-access sandbox on win32 for a fresh turn', () => {
    setPlatform('win32');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] });
    expect(args).toContain('--sandbox');
    expect(args[args.indexOf('--sandbox') + 1]).toBe('danger-full-access');
  });

  it('uses -c sandbox_mode="danger-full-access" (not --sandbox) on a resume turn under WSL/win32', () => {
    setPlatform('win32');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: 'thread-1' } });
    expect(args).not.toContain('--sandbox');
    expect(args).toContain('sandbox_mode="danger-full-access"');
  });

  it('uses -c sandbox_mode="workspace-write" plus network_access on a resume turn on a normal host', () => {
    setPlatform('darwin');
    delete process.env.WSL_DISTRO_NAME;
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: 'thread-1' } });
    expect(args).not.toContain('--sandbox');
    expect(args).toContain('sandbox_mode="workspace-write"');
    expect(args).toContain('sandbox_workspace_write.network_access=true');
  });

  it('uses "exec resume" with the thread id as the trailing positional when resumeSessionId is set', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: 'thread-xyz' } });
    expect(args.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(args[args.length - 1]).toBe('thread-xyz');
  });

  it('uses plain "exec" (no resume) when resumeSessionId is an empty string', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: '' } });
    expect(args[0]).toBe('exec');
    expect(args[1]).not.toBe('resume');
  });

  it('does NOT append -C/--add-dir on a resume turn even if cwd/extraAllowedDirs are set', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/extra'], options: {}, runtimeContext: { resumeSessionId: 'thread-1', cwd: '/proj' } });
    expect(args).not.toContain('-C');
    expect(args).not.toContain('--add-dir');
  });

  it('omits -C when runtimeContext.cwd is absent on a fresh turn', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} });
    expect(args).not.toContain('-C');
  });

  it('appends one --add-dir per non-empty string dir on a fresh turn, filtering blanks', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: ['/a', '', '/b'] });
    const dirFlags = args.reduce<string[]>((acc, v, i) => (v === '--add-dir' ? [...acc, args[i + 1]!] : acc), []);
    expect(dirFlags).toEqual(['/a', '/b']);
  });

  it('tolerates an explicit null extraAllowedDirs on a fresh turn (the `|| []` fallback, distinct from the default param)', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: null as unknown as string[] });
    expect(args).not.toContain('--add-dir');
  });

  it('adds --model <id> for a concrete model selection', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'gpt-5' } });
    expect(args).toContain('--model');
    expect(args[args.indexOf('--model') + 1]).toBe('gpt-5');
  });

  it('omits --model for the "default" sentinel and when falsy', () => {
    setPlatform('darwin');
    expect(codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'default' } })).not.toContain('--model');
    expect(codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: '' } })).not.toContain('--model');
  });

  it('adds a -c model_reasoning_effort override for a concrete reasoning selection', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { model: 'gpt-5', reasoning: 'high' } });
    expect(args).toContain('model_reasoning_effort="high"');
  });

  // A launch that skipped selection resolution still names Codex's own default level, so the
  // user's config.toml cannot run a level the picker never showed.
  it.each(['default', '', 'max', 'ultra', 'minimal', 'none', 'nonsense'])('passes Codex\'s default medium effort for the legacy, unknown or empty level %j', (reasoning) => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning } });
    expect(args.filter((arg) => arg.startsWith('model_reasoning_effort='))).toEqual(['model_reasoning_effort="medium"']);
  });

  it('passes the default medium effort when no reasoning option is given at all', () => {
    setPlatform('darwin');
    expect(codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: {} })).toContain('model_reasoning_effort="medium"');
  });

  it('adds --disable plugins when the host explicitly disables plugins', () => {
    setPlatform('darwin');
    const args = buildCodexArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], codex: { disablePlugins: true } });
    expect(args).toContain('--disable');
    expect(args[args.indexOf('--disable') + 1]).toBe('plugins');
  });

  it('omits --disable plugins for absent or explicitly enabled host policy', () => {
    setPlatform('darwin');
    expect(codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [] })).not.toContain('--disable');
    expect(buildCodexArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], codex: { disablePlugins: false } })).not.toContain('--disable');
  });

  it('defaults extraAllowedDirs/options/runtimeContext when omitted entirely', () => {
    setPlatform('darwin');
    expect(() => codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] })).not.toThrow();
  });

  it('adds -i <path> for each attachment path on a fresh turn (not silently dropped)', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: ['/img/one.png', '/notes/two.md'] }, { extraAllowedDirs: [], options: {}, runtimeContext: { cwd: '/proj' } });
    const attachFlags = args.reduce<string[]>((acc, v, i) => (v === '-i' ? [...acc, args[i + 1]!] : acc), []);
    expect(attachFlags).toEqual(['/img/one.png', '/notes/two.md']);
  });

  it('adds -i <path> on a resume turn too, unlike -C/--add-dir which are create-only', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: ['/img/one.png'] }, { extraAllowedDirs: [], options: {}, runtimeContext: { resumeSessionId: 'thread-1' } });
    expect(args).toContain('-i');
    expect(args[args.indexOf('-i') + 1]).toBe('/img/one.png');
    // The resume thread id positional must still come after every flag, attachments included.
    expect(args[args.length - 1]).toBe('thread-1');
  });

  it('filters out non-string/empty attachment path entries', () => {
    setPlatform('darwin');
    const args = codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: ['', 123 as unknown as string, '/img/ok.png'] });
    const attachFlags = args.reduce<string[]>((acc, v, i) => (v === '-i' ? [...acc, args[i + 1]!] : acc), []);
    expect(attachFlags).toEqual(['/img/ok.png']);
  });

  it('adds no -i flag when imagePaths is empty or nullish', () => {
    setPlatform('darwin');
    expect(codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] })).not.toContain('-i');
    expect(codexAgentDef.buildArgs({ prompt: 'hi', imagePaths: null as unknown as string[] })).not.toContain('-i');
  });
});

describe('codexAgentDef.imageDelivery', () => {
  it('declares "native" so attachments are never silently dropped (regression: was undefined)', () => {
    expect(codexAgentDef.imageDelivery).toBe('native');
  });
});


/**
 * The real catalog shape, trimmed to the fields these tests read. Copied from a live
 * `codex debug models` run (codex-cli 0.153.4) — the effort sets below are NOT invented: Astra and
 * the Sol/Terra models really do offer `ultra`, Luna stops at `max`, and 5.5 / 5.4-mini stop at
 * `xhigh`. That per-model divergence is the whole reason a single global effort list is wrong.
 */
const LIVE_CATALOG_SHAPE = JSON.stringify({
  models: [
    {
      slug: 'gpt-6-astra',
      display_name: 'GPT-6 Astra',
      visibility: 'list',
      supported_reasoning_levels: [
        { effort: 'low' }, { effort: 'medium' }, { effort: 'high' },
        { effort: 'xhigh' }, { effort: 'max' }, { effort: 'ultra' },
      ],
    },
    {
      slug: 'gpt-reserve',
      visibility: 'hide',
      supported_reasoning_levels: [{ effort: 'low' }, { effort: 'nonsense-internal-level' }],
    },
    {
      slug: 'gpt-5.5',
      visibility: 'list',
      supported_reasoning_levels: [
        { effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' },
      ],
    },
  ],
});

describe('parseCodexDebugModels — per-model reasoning levels', () => {
  it("carries each model's catalog default_reasoning_level as the row's defaultReasoning", () => {
    const models = parseCodexDebugModels({ stdout: JSON.stringify({ models: [
      { slug: 'gpt-6.3-astra', default_reasoning_level: 'medium' },
      { slug: 'gpt-6.2-sol', default_reasoning_level: ' low ' },
      { slug: 'gpt-x' },
    ] }) });
    expect(models?.find((m) => m.id === 'gpt-6.3-astra')?.defaultReasoning).toBe('medium');
    expect(models?.find((m) => m.id === 'gpt-6.2-sol')?.defaultReasoning).toBe('low');
    expect(models?.find((m) => m.id === 'gpt-x')).not.toHaveProperty('defaultReasoning');
  });

  it("carries each model's own supported_reasoning_levels on its option row", () => {
    const models = parseCodexDebugModels({ stdout: LIVE_CATALOG_SHAPE });
    const astra = models?.find((m) => m.id === 'gpt-6-astra');
    expect(astra?.reasoning?.map((r) => r.id)).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    // Not the same set — a global list cannot be right for both.
    const gpt55 = models?.find((m) => m.id === 'gpt-5.5');
    expect(gpt55?.reasoning?.map((r) => r.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('labels the levels the way the picker already spells them', () => {
    const models = parseCodexDebugModels({ stdout: LIVE_CATALOG_SHAPE });
    const astra = models?.find((m) => m.id === 'gpt-6-astra');
    expect(astra?.reasoning?.map((r) => r.label)).toEqual(['Low', 'Medium', 'High', 'XHigh', 'Max', 'Ultra']);
  });

  it('accepts a bare-string level as well as the {effort} object form', () => {
    const models = parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ slug: 'm', supported_reasoning_levels: ['low', { effort: 'high' }] }] }) }
    );
    expect(models?.find((m) => m.id === 'm')?.reasoning?.map((r) => r.id)).toEqual(['low', 'high']);
  });

  it('skips an object level whose effort is not a string, and a level of any other type', () => {
    const models = parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ slug: 'm', supported_reasoning_levels: [{ effort: 5 }, 7, null, 'low'] }] }) });
    expect(models?.find((m) => m.id === 'm')?.reasoning?.map((r) => r.id)).toEqual(['low']);
  });

  it('falls back to a capitalized label for an effort token with no spelled-out label', () => {
    const models = parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ slug: 'm', supported_reasoning_levels: ['turbo'] }] }) });
    expect(models?.find((m) => m.id === 'm')?.reasoning).toEqual([{ id: 'turbo', label: 'Turbo' }]);
  });

  it('omits `reasoning` when every declared level is unusable', () => {
    const models = parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ slug: 'm', supported_reasoning_levels: [7, ''] }] }) });
    expect(models?.find((m) => m.id === 'm')).toEqual({ id: 'm', label: 'm' });
  });

  it('omits `reasoning` entirely for a model that declares no levels', () => {
    const models = parseCodexDebugModels({ stdout: JSON.stringify({ models: [{ slug: 'm' }] }) });
    expect(models?.find((m) => m.id === 'm')).toEqual({ id: 'm', label: 'm' });
  });
});

describe('unionModelReasoningOptions', () => {
  it('unions every listed model\'s picker levels, without `max` or `ultra` and with no Default entry', () => {
    const models = parseCodexDebugModels({ stdout: LIVE_CATALOG_SHAPE })!;
    expect(unionModelReasoningOptions({ models: models })?.map((r) => r.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('keeps only the picker levels the models offer, in first-seen catalog order', () => {
    expect(unionModelReasoningOptions({ models: [
      { id: 'a', label: 'a', reasoning: [{ id: 'high', label: 'High' }, { id: 'minimal', label: 'Minimal' }] },
      { id: 'b', label: 'b', reasoning: [{ id: 'low', label: 'Low' }] },
    ] })?.map((r) => r.id)).toEqual(['high', 'low']);
  });

  it('never surfaces a hidden model\'s private levels', () => {
    // `gpt-reserve` is `visibility: "hide"` and carries a bogus level; it is filtered out by
    // `parseCodexDebugModels` before the union ever sees it. Asserted here, not just implied by the
    // test above, because the union is the thing that renders.
    const models = parseCodexDebugModels({ stdout: LIVE_CATALOG_SHAPE })!;
    expect(unionModelReasoningOptions({ models: models })?.map((r) => r.id)).not.toContain('nonsense-internal-level');
  });

  it('returns null when no model carries levels, so the caller keeps its static list', () => {
    expect(unionModelReasoningOptions({ models: [{ id: 'default', label: 'Default' }, { id: 'm', label: 'm' }] })).toBeNull();
    expect(unionModelReasoningOptions({ models: [] })).toBeNull();
  });
});

describe('codexAgentDef.deriveReasoningOptions', () => {
  it('is declared, and turns the live catalog into the effort list the picker renders', () => {
    const models = parseCodexDebugModels({ stdout: LIVE_CATALOG_SHAPE })!;
    expect(codexAgentDef.deriveReasoningOptions?.({ models: models })?.map((r) => r.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
  });
});

describe('codexAgentDef.buildArgs — permission and sandbox matrix', () => {
  const originalPlatform = process.platform;
  const originalWsl = process.env.WSL_DISTRO_NAME;
  const originalSandboxMode = process.env.CODEX_SANDBOX_MODE;
  const LOCKED_FEATURES = [
    '-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false',
    '-c', 'features.code_mode=false', '-c', 'features.apply_patch_freeform=false',
    '-c', 'features.multi_agent=false', '-c', 'features.collab=false', '-c', 'features.plugins=false',
    '-c', 'features.apps=false', '-c', 'features.skill_mcp_dependency_install=false',
    '-c', 'approval_policy="never"',
  ];
  const DEFAULT_EFFORT = ['-c', 'model_reasoning_effort="medium"'];

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    delete process.env.WSL_DISTRO_NAME;
    delete process.env.CODEX_SANDBOX_MODE;
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    if (originalWsl === undefined) delete process.env.WSL_DISTRO_NAME;
    else process.env.WSL_DISTRO_NAME = originalWsl;
    if (originalSandboxMode === undefined) delete process.env.CODEX_SANDBOX_MODE;
    else process.env.CODEX_SANDBOX_MODE = originalSandboxMode;
  });

  it('locks a fresh turn to read-only with every shell/patch/agent feature off when native tool access is off', () => {
    expect(codexAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: { nativeToolAccess: false } })).toEqual([
      'exec', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"', ...LOCKED_FEATURES, ...DEFAULT_EFFORT,
    ]);
  });

  it('applies the same lock on a resume turn, with the thread id last', () => {
    expect(codexAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: { nativeToolAccess: false }, runtimeContext: { resumeSessionId: 't1' } })).toEqual([
      'exec', 'resume', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"', ...LOCKED_FEATURES, ...DEFAULT_EFFORT, 't1',
    ]);
  });

  it('grants danger-full-access and never-approve for a trusted cli-parity bypass fresh turn', () => {
    expect(codexAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: { cliParity: true, permissionMode: 'bypass' } })).toEqual([
      'exec', '--json', '--skip-git-repo-check', '--sandbox', 'danger-full-access', '-c', 'approval_policy="never"', ...DEFAULT_EFFORT,
    ]);
  });

  it('grants danger-full-access via -c on a trusted cli-parity bypass resume turn', () => {
    expect(codexAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: { cliParity: true, permissionMode: 'bypass' }, runtimeContext: { resumeSessionId: 't1' } })).toEqual([
      'exec', 'resume', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="never"', ...DEFAULT_EFFORT, 't1',
    ]);
  });

  it('keeps the read-only lock (no bypass approval) for cli parity when native tool access is off', () => {
    expect(codexAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: { cliParity: true, permissionMode: 'bypass', nativeToolAccess: false } })).toEqual([
      'exec', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"', ...LOCKED_FEATURES, ...DEFAULT_EFFORT,
    ]);
  });

  it('keeps workspace-write and approvals for cli parity in restricted mode', () => {
    expect(codexAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: { cliParity: true, permissionMode: 'restricted' } })).toEqual([
      'exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=true', ...DEFAULT_EFFORT,
    ]);
  });

  it('uses a read-only sandbox on resume when only file writes are denied', () => {
    expect(codexAgentDef.buildArgs({ prompt: '', imagePaths: [] }, { options: { nativeCapabilities: { fileWrite: false } }, runtimeContext: { resumeSessionId: 't1' } })).toEqual([
      'exec', 'resume', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"', '-c', 'features.apply_patch_freeform=false', ...DEFAULT_EFFORT, 't1',
    ]);
  });

  it('honors the CODEX_SANDBOX_MODE operator override on a fresh turn', () => {
    process.env.CODEX_SANDBOX_MODE = 'danger-full-access';
    expect(codexAgentDef.buildArgs({ prompt: '', imagePaths: [] })).toEqual(['exec', '--json', '--skip-git-repo-check', '--sandbox', 'danger-full-access', ...DEFAULT_EFFORT]);
  });
});

describe('codexAgentDef.discoverModels', () => {
  it('falls back to the def\'s fallbackModels (minus the synthetic default) when the CLI is offline', async () => {
    const catalog = await codexAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(catalog.freshness).toBe('offline-fallback');
    expect(catalog.models.map((model) => model.id)).toEqual(codexAgentDef.fallbackModels.slice(1).map((model) => model.id));
  });

  it('parses `codex debug models` output through the def\'s catalog parser', async () => {
    const catalog = await codexAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: JSON.stringify({ models: [{ slug: 'gpt-x', display_name: 'GPT X' }] }) }) });
    expect(catalog.freshness).toBe('fresh');
    expect(catalog.models).toEqual([expect.objectContaining({ id: 'gpt-x', label: 'GPT X' })]);
  });
});


it('forwards an explicit effort byte-exact rather than silently clamping it by model name', () => {
  for (const [model, reasoning] of [['gpt-5.5', 'high'], ['gpt-5.1', 'xhigh'], ['gpt-5.1-codex-mini', 'low'], ['gpt-6.2-sol', 'medium']] as const) {
    const args = codexAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { options: { model, reasoning } });
    expect(args).toContain(`model_reasoning_effort="${reasoning}"`);
  }
});
