import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkCapabilities, keyExportNames, publicPackages, suggestRow } from '../check-capabilities.js';

describe('capabilities drift guard', () => {
  let root: string;
  function write(file: string, content: string): void {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const header = '| Entry point | What it does | Key exports / assets | Runtime | Static imports |\n|---|---|---|---|---|\n';
  const goodDoc = '# Jini capabilities\n\n## runtime · `@jini-ai/sample`\n\n' + header
    + '| `@jini-ai/sample` | Root. | `createSample`, `SampleOptions` | node | none yet |\n'
    + '| `@jini-ai/sample/picker` | Picker. | `pickModel`, `reExported()` | universal | none yet |\n'
    + '| `@jini-ai/sample/styles/*` | Stylesheets, e.g. `@jini-ai/sample/styles/base.css`. | files under this path | browser | none yet |\n'
    + '| `@jini-ai/sample/package.json` | Manifest | asset | node | — |\n'
    + '\nPlugins ship as `@jini-ai/sample/<id>`.\n';
  function check(doc: string) { return checkCapabilities({ repoRoot: root, docText: doc }); }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'jini-capabilities-'));
    write('CAPABILITIES-INDEX.md', goodDoc);
    write('packages/sample/package.json', JSON.stringify({
      name: '@jini-ai/sample',
      exports: {
        '.': { types: './dist/index.d.ts', import: './dist/index.js' },
        './picker': './dist/picker/index.js',
        './styles/*': './src/styles/*',
        './package.json': './package.json',
      },
      jini: { runtime: 'node', entries: { '.': 'node', './picker': 'universal', './styles/*': 'browser' } },
    }));
    write('packages/sample/src/index.ts', 'export function createSample() {}\nexport type SampleOptions = { id: string };\n');
    write('packages/sample/src/picker/index.ts', "export const pickModel = () => 1;\nexport * from './more.js';\n");
    write('packages/sample/src/picker/more.ts', 'export function reExported() {}\n');
    write('packages/internal/package.json', JSON.stringify({ name: '@jini-ai/internal', private: true, exports: { '.': './dist/index.js' } }));
    write('packages/internal/src/index.ts', 'export const internal = 1;\n');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('passes a document that names every public export with real key exports', () => {
    expect(check(goodDoc)).toEqual([]);
  });

  it('requires exported metadata assets in the guide too', () => {
    write('CAPABILITIES-INDEX.md', goodDoc);
    expect(check(goodDoc.replace(/^\| `@jini-ai\/sample\/package\.json`.*\n/m, ''))).toEqual([{
      rule: 'CAP-subpath-missing', file: 'packages/sample/package.json',
      reason: expect.stringContaining('no CAPABILITIES.md table row names `@jini-ai/sample/package.json`'),
    }]);
  });

  it('rejects a subpath covered only in the index', () => {
    write('CAPABILITIES.md', goodDoc.replace(/^\| `@jini-ai\/sample\/picker`.*\n/m, ''));
    expect(checkCapabilities({ repoRoot: root })).toEqual([{
      rule: 'CAP-subpath-missing', file: 'packages/sample/package.json',
      reason: expect.stringContaining('no CAPABILITIES.md table row names `@jini-ai/sample/picker`'),
    }]);
  });

  it('rejects an export missing from the index even when the guide has the row', () => {
    const index = goodDoc.replace(/^\| `@jini-ai\/sample\/picker`.*\n/m, '')
      + '\n| Task | Entry point | Use |\n|---|---|---|\n| Pick | `@jini-ai/sample/picker` | `pickModel` |\n';
    write('CAPABILITIES-INDEX.md', index);
    expect(check(goodDoc)).toEqual([{
      rule: 'CAP-index-subpath-missing', file: 'packages/sample/package.json',
      reason: expect.stringContaining('no CAPABILITIES-INDEX.md table row names `@jini-ai/sample/picker`'),
    }]);
  });

  it('requires the guide to cover packages even with a complete index', () => {
    write('CAPABILITIES-INDEX.md', goodDoc);
    expect(check('# Jini capabilities\n').map(v => v.rule)).toEqual([
      'CAP-package-missing', 'CAP-subpath-missing', 'CAP-subpath-missing', 'CAP-subpath-missing', 'CAP-subpath-missing',
    ]);
  });

  it('accepts a task row with the entry in the second column', () => {
    const guide = goodDoc.replace(/^\| `@jini-ai\/sample\/picker`.*\n/m, '');
    expect(check(guide + '\n| Task | Entry point | Use |\n|---|---|---|\n| Select | `@jini-ai/sample/picker` | `pickModel`, `reExported` |')).toEqual([]);
  });

  it('expands package-relative rows, checking each leaf and the literal wildcard', () => {
    write('CAPABILITIES-INDEX.md', goodDoc);
    const guide = '## runtime · `@jini-ai/sample`\n\n' + header + '| `@jini-ai/sample` | Root | | | |\n'
      + '\n| Prefix | Subpaths |\n|---|---|\n| . | `picker` `package.json` |\n| `styles` | `*` |';
    expect(check(guide)).toEqual([]);
    expect(check(guide.replace('`*`', '`base.css` `other.css`')).map(v => v.rule)).toEqual(['CAP-subpath-missing']);
    expect(check(guide.replace('`picker`', '`picker` `missing`'))).toEqual([{
      rule: 'CAP-unknown-subpath', file: 'CAPABILITIES.md:9', reason: expect.stringContaining('`@jini-ai/sample/missing`'),
    }]);
  });

  it('requires mixed named and type re-exports under their public names at the right entry', () => {
    write('packages/sample/src/index.ts', "export { createSample, startOwnParentWatchdog, type Ports as ParentWatchdogPorts } from './watchdog.js';\n"
      + 'export type SampleOptions = { id: string };');
    write('packages/sample/src/watchdog.ts', 'export function createSample() {} export function startOwnParentWatchdog() {} export interface Ports {}');
    const doc = goodDoc + '\nSee `startOwnParentWatchdog`.\n';
    expect(check(doc)).toEqual([{
      rule: 'CAP-export-missing', file: 'packages/sample/package.json',
      reason: expect.stringContaining('`startOwnParentWatchdog`, `ParentWatchdogPorts`'),
    }]);
    write('CAPABILITIES-INDEX.md', goodDoc.replace('`SampleOptions`', '`SampleOptions`, `ParentWatchdogPorts`'));
    expect(check(doc.replace('`createSample`', '`createSample`, `startOwnParentWatchdog`'))).toEqual([]);
  });

  it('detects missing names when a grouped guide entry and its index row omit them', () => {
    write('CAPABILITIES-INDEX.md', goodDoc.replace('`pickModel`, `reExported()`', ''));
    const doc = goodDoc.replace(/^\| `@jini-ai\/sample\/picker`.*\n/m, '')
      + '\n| Prefix | Subpaths |\n|---|---|\n| . | `picker` `styles/*` |';
    expect(check(doc)).toEqual([{
      rule: 'CAP-export-missing', file: 'packages/sample/package.json',
      reason: expect.stringContaining('`pickModel`, `reExported`'),
    }]);
  });

  it('requires a name on each barrel that exports it, even when another entry lists it', () => {
    write('packages/sample/src/index.ts', "export function createSample() {} export type SampleOptions = {};\n"
      + "export * from '@jini-ai/sample/picker';");
    const doc = goodDoc.replace('`SampleOptions`', '`SampleOptions`, `pickModel`');
    expect(check(doc)).toEqual([{
      rule: 'CAP-export-missing', file: 'packages/sample/package.json',
      reason: 'Add these undocumented exports of `@jini-ai/sample` to CAPABILITIES-INDEX.md: `reExported`',
    }]);
  });

  it('validates Import headers against the entry, including stale names', () => {
    const doc = goodDoc.replace('Entry point', 'Import');
    expect(check(doc)).toEqual([]);
    expect(check(doc.replace('`createSample`', '`createSample`, `obsolete`')).map(v => v.rule)).toEqual(['CAP-stale-export']);
  });

  it('follows star exports without forwarding the default', () => {
    write('packages/sample/src/picker/more.ts', 'export default 1; export function reExported() {}');
    expect(check(goodDoc)).toEqual([]);
  });

  it('checks index names even when the guide already covers every entry', () => {
    write('CAPABILITIES-INDEX.md', '| Entry point | Key exports / assets | Runtime | Static imports |\n|---|---|---|---|\n'
      + '| `@jini-ai/sample/picker` | `removedHelper` | universal | none yet |\n'
      + '| `@jini-ai/sample/gone` | asset | node | none yet |\n'
      + '\nSee `@jini-ai/nope`.\n\n' + goodDoc);
    expect(check(goodDoc)).toEqual([
      { rule: 'CAP-unknown-subpath', file: 'CAPABILITIES-INDEX.md:4', reason: expect.stringContaining('`@jini-ai/sample/gone`') },
      { rule: 'CAP-unknown-package', file: 'CAPABILITIES-INDEX.md:6', reason: expect.stringContaining('`@jini-ai/nope`') },
      { rule: 'CAP-stale-export', file: 'CAPABILITIES-INDEX.md:3', reason: expect.stringContaining('`removedHelper` is listed for `@jini-ai/sample/picker`') },
    ]);
  });

  it('fails a public subpath with no table row, naming the package, the key and the fix', () => {
    const violations = check(goodDoc.replace(/^\| `@jini-ai\/sample\/picker`.*\n/m, ''));
    expect(violations).toEqual([{
      rule: 'CAP-subpath-missing',
      file: 'packages/sample/package.json',
      reason: expect.stringMatching(/@jini-ai\/sample exports "\.\/picker" but no CAPABILITIES\.md table row names `@jini-ai\/sample\/picker`\. Add a row .*--suggest/),
    }]);
  });

  it('does not count a prose mention as a row', () => {
    const doc = goodDoc.replace(/^\| `@jini-ai\/sample\/picker`.*\n/m, '') + '\nSee `@jini-ai/sample/picker`.\n';
    expect(check(doc).map(violation => violation.rule)).toEqual(['CAP-subpath-missing']);
  });

  it('fails a public package the document never names', () => {
    const violations = check('# Jini capabilities\n');
    expect(violations.filter(violation => violation.rule === 'CAP-package-missing')).toEqual([{
      rule: 'CAP-package-missing', file: 'packages/sample/package.json',
      reason: expect.stringContaining('@jini-ai/sample is a public package but CAPABILITIES.md never names it'),
    }]);
    // A private package is internal: never required.
    expect(violations.some(violation => violation.reason.includes('@jini-ai/internal'))).toBe(false);
  });

  it('fails a subpath that does not exist, with its line and the manifest to check', () => {
    const violations = check(goodDoc + '| `@jini-ai/sample/gone` | Removed. | `x` | node | none yet |\n');
    expect(violations).toEqual([{
      rule: 'CAP-unknown-subpath', file: 'CAPABILITIES.md:13',
      reason: '`@jini-ai/sample/gone` is not an export of @jini-ai/sample: packages/sample/package.json has no "./gone" key in "exports". Remove the row, or rename it to the subpath that replaced it.',
    }]);
  });

  it('rejects a root import row for a package that only exports subpaths', () => {
    write('packages/sample/package.json', JSON.stringify({
      name: '@jini-ai/sample',
      exports: { './picker': './src/picker/index.ts' },
    }));
    const index = header + '| `@jini-ai/sample/picker` | Picker | `pickModel`, `reExported` | universal | — |\n';
    write('CAPABILITIES-INDEX.md', index);
    expect(check(index + '| `@jini-ai/sample` | Root | `createSample` | node | — |\n')).toEqual([{
      rule: 'CAP-unknown-subpath', file: 'CAPABILITIES.md:4',
      reason: expect.stringContaining('has no "." key in "exports"'),
    }]);
  });

  it('fails a package that does not exist', () => {
    const violations = check(goodDoc + '\nUse `@jini-ai/nope/thing`.\n');
    expect(violations).toEqual([{
      rule: 'CAP-unknown-package', file: 'CAPABILITIES.md:14',
      reason: expect.stringContaining('`@jini-ai/nope/thing` names package @jini-ai/nope, which is not a package under packages/'),
    }]);
  });

  it('fails a key export the entry no longer exports, following re-export chains first', () => {
    const doc = goodDoc.replace('`pickModel`, `reExported()`', '`pickModel`, `reExported()`, `removedHelper`');
    expect(check(doc)).toEqual([{
      rule: 'CAP-stale-export', file: 'CAPABILITIES.md:8',
      reason: '`removedHelper` is listed for `@jini-ai/sample/picker`, but that entry (packages/sample/src/picker/index.ts) does not export it. Replace it with a name the entry exports, or remove it.',
    }]);
  });

  it('checks the lookup table\'s Use column against the named entry', () => {
    const doc = goodDoc + '\n| Task | Entry point | Use |\n|---|---|---|\n| pick a model | `@jini-ai/sample/picker` | `pickModel()`, `invented()` |\n';
    expect(check(doc).map(violation => violation.reason)).toEqual([expect.stringContaining('`invented` is listed for `@jini-ai/sample/picker`')]);
  });

  it('reports a missing CAPABILITIES.md instead of passing silently', () => {
    expect(checkCapabilities({ repoRoot: root })).toEqual([expect.objectContaining({ rule: 'CAP-doc-missing', file: 'CAPABILITIES.md' })]);
  });

  it('reports a missing export index even when the guide is complete', () => {
    rmSync(join(root, 'CAPABILITIES-INDEX.md'));
    expect(check(goodDoc)).toEqual([expect.objectContaining({ rule: 'CAP-doc-missing', file: 'CAPABILITIES-INDEX.md' })]);
  });

  it('suggests all names for a barrel with more than three exports', () => {
    write('packages/sample/src/index.ts', 'export const a = 1, b = 2, c = 3; export type Params = {};');
    const entry = publicPackages({ repoRoot: root }).find(pkg => pkg.name === '@jini-ai/sample')!.entries[0]!;
    expect(suggestRow(entry)).toBe('| `@jini-ai/sample` | `a`, `b`, `c`, `Params` | node | unscanned |');
  });

  it('suggests a row from the entry source', () => {
    const picker = publicPackages({ repoRoot: root }).find(pkg => pkg.name === '@jini-ai/sample')!.entries.find(entry => entry.key === './picker')!;
    expect(suggestRow(picker)).toBe('| `@jini-ai/sample/picker` | `pickModel`, `reExported` | universal | unscanned |');
    expect(keyExportNames([{ name: 'LIMIT', typeOnly: false }, { name: 'Options', typeOnly: true }, { name: 'createThing', typeOnly: false }, { name: 'helper', typeOnly: false }]))
      .toEqual(['createThing', 'helper', 'LIMIT']);
  });
});

it('indexes both credentialed HTTP tool factories', async () => {
  const { readFileSync } = await import('node:fs');
  const inventory = JSON.parse(readFileSync('packages/devops/capabilities.json', 'utf8'));
  const tools = inventory.find((entry: { entryPoint: string }) =>
    entry.entryPoint === '@jini-ai/integrations/credentialed-http/tools');
  expect(tools.guardIdentifiers).toEqual(expect.arrayContaining(['createCredentialSaveHandlers', 'createSavedTokenTools']));
});
