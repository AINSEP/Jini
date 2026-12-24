/** Negative and positive fixtures for the consolidated publish guards.
 * They run inside guard before its real-tree scan, so removing a rule cannot print a false OK.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkPackageLayers } from '../check-package-layers.js';
import { importSites } from './import-sites.js';
import { checkSourceNeutrality } from './source-neutrality.js';
import { checkSubpathIsolation } from '../check-subpath-isolation.js';

export function runPublishHygieneSelfTest(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): string[] {
  const root = mkdtempSync(join(tmpdir(), 'jini-publish-guard-'));
  const failures: string[] = [];
  const tools = createPublishFixtureTools(root, failures);
  try {
    writePublishManifests(tools);
    checkNeutralityFixtures(tools);
    writeLayerFixtures(tools.write);
    checkLayerFixtures(tools);
    checkIsolationFixtures(tools);
    failures.push(...injectionSelfTest({ root: join(root, 'injection') }));
    return failures;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

function createPublishFixtureTools(root: string, failures: string[]) {
  function write(file: string, content: string): void {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content);
  }
  function manifest(name: string, dependencies: Record<string, string> = {}, extra: object = {}): void {
    write(`packages/${name}/package.json`, JSON.stringify({ name: `@jini-ai/${name}`, dependencies, ...extra }));
  }
  function expect(condition: boolean, description: string): void { if (!condition) failures.push(description); }
  return { root, write, manifest, expect };
}

function checkNeutralityFixtures({ root, write, expect }: ReturnType<typeof createPublishFixtureTools>): void {
  const forbidden = writeNeutralityFixtures(write);
  const neutrality = checkSourceNeutrality({ repoRoot: root });
  const has = (file: string, rule?: string) => neutrality.some(v => v.file.endsWith(file) && (!rule || v.rule === rule));
  expect(has('identity.mts', 'N1-consumer-identity'), 'identity comments must fail case-insensitively');
  expect(has('path.cts', 'N2-consumer-path'), 'desktop path comments must fail');
  for (let index = 0;index < forbidden.length;index++) expect(has(`literal-${index}.ts`), `literal ${forbidden[index]} must fail`);
  for (const file of ['template.ts', 'css.css', 'jsx.tsx', 'after-regex.ts', 'escaped.ts']) expect(has(file), `${file} must fail`);
  for (const file of ['site-copy.ts', 'site-copy.css', 'site-copy.tsx']) expect(!has(file), `${file} generic site wording must pass`);
  expect(!has('headers.ts'), 'HTTP sec- headers must not match uppercase specification IDs');
  expect(!has('ok.ts'), 'neutral URLs/regexes and rationale comments must pass');
  expect(!has('fixture.ts') && !has('fixture.test.ts'), 'both test exclusions must work');
  write('scripts/source-neutrality-allowlist.json', JSON.stringify([{ file: 'packages/core/src/identity.mts', rule: 'N1-consumer-identity', reason: '' }]));
  expect(checkSourceNeutrality({ repoRoot: root }).some(v => v.rule === 'N0-allowlist'), 'empty exception reason must fail');
  write('scripts/source-neutrality-allowlist.json', JSON.stringify([{ file: 'packages/core/src/identity.mts', rule: 'N1-consumer-identity', reason: 'fixture exception' }]));
  expect(!checkSourceNeutrality({ repoRoot: root }).some(v => v.file.endsWith('identity.mts')), 'exact reasoned exception must work');
}

function writeNeutralityFixtures(write: ReturnType<typeof createPublishFixtureTools>["write"]): string[] {
  // REGRESSION: fails if neutrality is case-sensitive or strips consumer identity comments.
  write('packages/core/src/identity.mts', '// tOvU consumer\nexport const value = 1;');
  // REGRESSION: fails if only the website path is forbidden.
  write('packages/core/src/path.cts', '// apps/desktop/bootstrap\nexport const value = 1;');
  const forbidden = ['Settings →', 'EXTERNAL_MCP', 'g3-approval', 'U-001', 'REQ-42', 'SEC-42', 'INV-42', 'SPEC-42'];
  for (const [index, token] of forbidden.entries()) {
    write(`packages/core/src/literal-${index}.ts`, `export const value = ${JSON.stringify(token)};`);
  }
  // REGRESSION: fails if template substitutions hide a runtime specification ID.
  write('packages/core/src/template.ts', 'export const value = `host ${42} SPEC-42`;');
  write('packages/core/src/css.css', 'a { content: "EXTERNAL_MCP"; }');
  write('packages/core/src/jsx.tsx', 'export const view = <p>Settings →</p>;');
  // PARITY: specification references remain legal in rationale comments, URLs and regexes
  // must not make the parser discard a following runtime literal.
  write('packages/core/src/ok.ts', '// SPEC-42; this site was the old wording\nexport const url = "https://example.com";\nexport const pattern = /https?:\\/\\//;');
  write('packages/core/src/after-regex.ts', 'export const pattern = /https?:\\/\\//; export const value = "REQ-42";');
  write('packages/core/src/escaped.ts', 'export const value = "R\\u0045Q-42";');
  write('packages/core/src/__tests__/fixture.ts', 'export const value = "tovu";');
  write('packages/core/src/fixture.test.ts', 'export const value = "tovu";');
  // Generic site wording must pass in strings, CSS and JSX while real host tokens fail.
  write('packages/core/src/site-copy.ts', 'export const value = "this site";');
  write('packages/core/src/site-copy.css', 'a { content: "this site"; }');
  write('packages/core/src/site-copy.tsx', 'export const view = <p>this site</p>;');
  // HTTP security header casing is unrelated to uppercase specification IDs.
  write('packages/core/src/headers.ts', 'export const names = ["sec-gpc", "Sec-GPC", "sec-fetch-site"];');
  return forbidden;
}

function writePublishManifests({ write, manifest }: ReturnType<typeof createPublishFixtureTools>): void {
  write('scripts/source-neutrality-allowlist.json', '[]');
  manifest('core'); manifest('protocol', { '@jini-ai/core': '*' });
  manifest('platform', { '@jini-ai/core': '*' }); manifest('sidecar');
  manifest('cli', { '@jini-ai/sidecar': '*' });
  manifest('oauth', { '@jini-ai/mcp': '*' }); manifest('mcp', { '@jini-ai/oauth': '*' });
  manifest('http-kit', { '@jini-ai/cms': '*' }); manifest('cms');
  manifest('chat', { '@jini-ai/platform': '*', '@jini-ai/ui': '*' }); manifest('ui', { '@jini-ai/platform': '*' });
  manifest('analytics', { '@jini-ai/core': '*' });
  manifest('infra', { '@jini-ai/server': '*' }); manifest('server');
  manifest('user-management', {}, { peerDependencies: { '@jini-ai/ui': '*' }, peerDependenciesMeta: { '@jini-ai/ui': { optional: true } } });

}

function writeLayerFixtures(write: ReturnType<typeof createPublishFixtureTools>["write"]): void {
  // REGRESSION: fails if layers scan only manifests or ignore type-only imports.
  write('packages/core/src/up.ts', "import type { X } from '@jini-ai/platform';");
  write('packages/cli/src/ok.ts', "import { X } from '@jini-ai/sidecar';");
  write('packages/chat/src/bad.ts', "import { X } from '@jini-ai/platform/fs';");
  write('packages/ui/src/ok.ts', "import { X } from '@jini-ai/platform/fetch-with-timeout';");
  // Browser-safe leaf is legal; its Node barrel and nested private paths remain forbidden.
  write('packages/ui/src/endpoint-policy.ts', "import { X } from '@jini-ai/platform/net/endpoint-policy';");
  write('packages/ui/src/net-barrel.ts', "import { X } from '@jini-ai/platform/net';");
  write('packages/ui/src/endpoint-private.ts', "import { X } from '@jini-ai/platform/net/endpoint-policy/private';");
  write('packages/user-management/src/react/ok.ts', "import { X } from '@jini-ai/ui';");
  write('packages/user-management/src/core/bad.ts', "import { X } from '@jini-ai/ui';");
  // REGRESSION: fails if the approved chat React peer edge is rejected.
  write('packages/chat/src/react/components/ok.tsx', "import { X } from '@jini-ai/ui'; import { Y } from '@jini-ai/ui/a2ui';");
  write('packages/chat/src/react/hooks/ok.ts', "import type { X } from '@jini-ai/ui/mcp-ui';");
  // REGRESSION: fails if the React exception leaks into framework-free chat code.
  write('packages/chat/src/core/bad.tsx', "import { X } from '@jini-ai/ui'; const y = import('@jini-ai/ui/mcp-ui');");
  write('packages/chat/src/reactive/bad.ts', "const x = require('@jini-ai/ui');");
  // REGRESSION: fails if analytics is omitted from L4 or allowed a domain peer.
  write('packages/analytics/src/ok.ts', "import type { X } from '@jini-ai/core/primitives';");
  write('packages/analytics/src/bad.ts', "import { X } from '@jini-ai/chat';");
}

function checkLayerFixtures({ root, expect }: ReturnType<typeof createPublishFixtureTools>): void {
  // Layer-table fixtures: the injection rules (base-only edges) would reject every legal layer edge here.
  const layers = checkPackageLayers({ repoRoot: root }, { injection: false });
  const layerHas = (file: string, rule: string) => layers.some(v => v.file.endsWith(file) && v.rule === rule);
  expect(layerHas('core/src/up.ts', 'L1-layer-edge'), 'upward type-only source import must fail');
  expect(layerHas('http-kit/package.json', 'L1-layer-edge'), 'upward manifest edge must fail');
  expect(layerHas('oauth/package.json', 'L1-layer-edge') && layerHas('mcp/package.json', 'L1-layer-edge'), 'both MCP/OAuth directions must fail');
  expect(layerHas('chat/src/bad.ts', 'L2-browser-platform'), 'browser platform subpath must fail');
  expect(!layerHas('ui/src/endpoint-policy.ts', 'L2-browser-platform'), 'browser-safe endpoint policy must pass');
  expect(layerHas('ui/src/net-barrel.ts', 'L2-browser-platform') && layerHas('ui/src/endpoint-private.ts', 'L2-browser-platform'), 'Node barrel and private endpoint paths must fail');
  expect(layerHas('user-management/src/core/bad.ts', 'L1-layer-edge'), 'optional React peer must stay in React integration');
  expect(!layerHas('chat/package.json', 'L1-layer-edge'), 'chat UI declaration must cover React integration');
  expect(layerHas('chat/src/core/bad.tsx', 'L1-layer-edge') && layerHas('chat/src/reactive/bad.ts', 'L1-layer-edge'), 'chat UI imports must stay inside src/react');
  expect(layerHas('analytics/src/bad.ts', 'L1-layer-edge'), 'analytics domain peer must fail');
  // PARITY: a layer-6 package still cannot depend on its server peer (infra took over the retired sqlite facade's fixture).
  expect(layerHas('infra/package.json', 'L1-layer-edge'), 'infra server edge must fail');
  for (const file of ['cli/src/ok.ts', 'ui/src/ok.ts', 'user-management/src/react/ok.ts', 'chat/src/react/components/ok.tsx', 'chat/src/react/hooks/ok.ts', 'analytics/src/ok.ts', 'analytics/package.json']) {
    expect(!layers.some(v => v.file.endsWith(file)), `${file} listed exception must pass`);
  }
  expect(layers.some(v => v.file.endsWith('core/src/up.ts') && v.rule === 'L3-undeclared-edge'), 'undeclared source edge must fail');
}

function checkIsolationFixtures({ root, write, manifest, expect }: ReturnType<typeof createPublishFixtureTools>): void {
  // Fail closed: prove domain isolation and optional-peer classification, then the valid opt-in case.
  manifest('isolation-fixture', { 'domain-driver': '*' }, {
    exports: { './alpha': './dist/alpha/index.js', './beta': './dist/beta/index.js', './core': './dist/core/index.js' },
    sideEffects: false, peerDependencies: { 'domain-driver': '*' }, peerDependenciesMeta: { 'domain-driver': { optional: true } },
  });
  write('packages/isolation-fixture/src/alpha/index.ts', "export * from '../core/bridge.js';");
  write('packages/isolation-fixture/src/core/bridge.ts', "export { value } from '../beta/index.js';");
  write('packages/isolation-fixture/src/beta/index.ts', "import 'domain-driver'; export const value = 1;");
  write('packages/isolation-fixture/src/core/index.ts', 'export const common = true;');
  const isolation = checkSubpathIsolation({ repoRoot: root });
  expect(isolation.some(v => v.rule === 'SI-domain' && v.file.endsWith('core/bridge.ts')), 'indirect runtime cross-domain import must fail');
  expect(isolation.some(v => v.rule === 'SI-optional-peer' && v.file.endsWith('isolation-fixture/package.json')), 'unclassified optional peer must fail');
  write('packages/isolation-fixture/src/alpha/index.ts', "import type { value } from '../beta/index.js'; export { common } from '../core/index.js';");
  write('packages/isolation-fixture/src/core/bridge.ts', 'export const unused = true;');
  manifest('isolation-fixture', {}, {
    exports: { './alpha': './dist/alpha/index.js', './beta': './dist/beta/index.js', './core': './dist/core/index.js' },
    sideEffects: false, peerDependencies: { 'domain-driver': '*' }, peerDependenciesMeta: { 'domain-driver': { optional: true } },
    jini: { optionalPeers: { 'domain-driver': 'opt-in: beta adapter — This feature needs domain-driver.' } },
  });
  expect(!checkSubpathIsolation({ repoRoot: root }).some(v => v.file.includes('isolation-fixture/')), 'type-only sibling, shared core and optional peer must pass');
}


/** L5-L7 controls on their own tree: the real gate runs these rules, so removing one must fail here. */
function injectionSelfTest(required: { root: string }): string[] {
  const failures: string[] = [];
  const expect = (condition: boolean, description: string): void => { if (!condition) failures.push(description); };
  const write = (file: string, content: string | object): void => {
    const path = join(required.root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  };
  for (const name of ['core', 'protocol', 'platform']) write(`packages/${name}/package.json`, { name: `@jini-ai/${name}` });
  write('packages/daemon/package.json', { name: '@jini-ai/daemon', dependencies: { '@jini-ai/core': '*', '@jini-ai/protocol': '*' }, imports: { '#platform': '@jini-ai/platform' } });
  write('packages/ui/package.json', { name: '@jini-ai/ui' });
  write('packages/daemon/src/ok.ts', "import { a } from '@jini-ai/core/records'; import type { B } from '@jini-ai/protocol'; export { a };");
  write('packages/daemon/src/bad.ts', "import { run } from '@jini-ai/platform/fs'; export { run };");
  write('packages/daemon/src/template.ts', 'export const d = import(`@jini-ai/platform/net`);');
  write('packages/daemon/src/alias.ts', "import { a } from '#platform'; export { a };");
  write('packages/core/src/impure.ts', 'export const home = process.env.HOME;');
  write('packages/core/src/injected.ts', 'export const create = ({ fetch }: { fetch: (url: string) => unknown }) => ({ run: (url: string) => fetch(url) });');
  write('packages/ui/src/a.css', '.a { color: var(--unlisted-token); }');
  write('packages/ui/src/styles/variables.css', ':root { --jini-set: 1px; --jini-unset: var(--jini-missing); }');
  write('packages/ui/src/b.css', '.b { width: var(--jini-set); gap: var(--jini-unset); }');
  write('packages/ui/src/custom.ts', `
    const read = '--jini-read';
    style.getPropertyValue(read);
    const written = '--jini-written';
    style.setProperty(written, 'red');
    export const css = ':root { --jini-inline: red; }';
  `);
  write('packages/ui/src/custom.css', `
    .example {
      color: var(--jini-read);
      width: var(--jini-set, var(--jini-unused));
      background: var(--jini-written);
      border-color: var(--jini-inline);
      height: var(--jini-absent, var(--jini-needed));
    }
  `);
  // The ratchet: a stale allowance fails, and so does any allowance the trusted base did not have.
  write('scripts/injection-debt.json', { entries: [{ rule: 'L5-injected-edge', file: 'packages/daemon/src/gone.ts', spec: '@jini-ai/platform', kind: 'import', count: 1, lane: 'T' }] });
  const found = checkPackageLayers({ repoRoot: required.root }, { warn: () => undefined, debtBase: () => [] });
  const has = (file: string, rule: string): boolean => found.some(v => v.file.endsWith(file) && v.rule === rule);
  expect(has('scripts/injection-debt.json', 'injection-debt-stale'), 'a stale debt allowance must fail');
  expect(has('scripts/injection-debt.json', 'injection-debt-growth'), 'debt growth against the base must fail');
  expect(!found.some(v => v.file.endsWith('daemon/src/ok.ts')), 'core and protocol imports must pass the base rule');
  expect(has('daemon/src/bad.ts', 'L5-injected-edge'), 'a non-base package import must fail L5');
  expect(has('daemon/src/template.ts', 'L5-injected-edge'), 'a template-literal dynamic import must fail L5');
  expect(has('daemon/src/alias.ts', 'L5-injected-edge'), 'a #imports alias of another package must fail L5');
  expect(has('core/src/impure.ts', 'L6-base-purity'), 'a process read in core must fail L6');
  expect(!found.some(v => v.file.endsWith('core/src/injected.ts')), 'an injected fetch port must pass L6');
  let parsed = true;
  try { importSites({ file: 'bad.mjs', source: 'export const = ;' }); } catch { parsed = false; }
  expect(!parsed, 'an unparsable file must fail closed, not report zero imports');
  expect(has('ui/src/a.css', 'L7-css-tokens'), 'an unlisted CSS token must fail L7');
  expect(has('ui/src/b.css', 'L8-css-undefined'), 'a variable with no value and no fallback must fail L8');
  const undefinedCustom = found.filter(v => v.rule === 'L8-css-undefined' && v.file.endsWith('custom.css'));
  expect(undefinedCustom.length === 2 && ['--jini-needed', '--jini-read'].every(name =>
    undefinedCustom.some(v => v.reason.startsWith(`CSS reads ${name},`))),
    'L8 must count writes and declarations, and report only the fallback branches that CSS reaches');
  return failures;
}
