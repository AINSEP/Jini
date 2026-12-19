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
  const header = '| Entry point | What it does | Key exports / assets | Runtime | Used by |\n|---|---|---|---|---|\n';
  const goodDoc = '# Jini capabilities\n\n## runtime · `@jini-ai/sample`\n\n' + header
    + '| `@jini-ai/sample` | Root. | `createSample`, `SampleOptions` | node | none yet |\n'
    + '| `@jini-ai/sample/picker` | Picker. | `pickModel`, `reExported()` | universal | none yet |\n'
    + '| `@jini-ai/sample/styles/*` | Stylesheets, e.g. `@jini-ai/sample/styles/base.css`. | files under this path | browser | none yet |\n'
    + '\nPlugins ship as `@jini-ai/sample/<id>`.\n';
  function check(doc: string) { return checkCapabilities({ repoRoot: root, docText: doc }); }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'jini-capabilities-'));
    write('CAPABILITIES-INDEX.md', '# Full export index\n');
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

  it('combines rows from the guide and index, parsing each file with its own header', () => {
    write('CAPABILITIES.md', goodDoc.replace(/^\| `@jini-ai\/sample\/picker`.*\n/m, ''));
    write('CAPABILITIES-INDEX.md', '| Entry point | Key exports / assets | Runtime | Used by |\n|---|---|---|---|\n'
      + '| `@jini-ai/sample/picker` | `pickModel`, `reExported` | universal | none yet |\n');
    expect(checkCapabilities({ repoRoot: root })).toEqual([]);
  });

  it('accepts a package named and covered only in the index', () => {
    write('CAPABILITIES-INDEX.md', goodDoc);
    expect(check('# Jini capabilities\n')).toEqual([]);
  });

  it('checks index names even when the guide already covers every entry', () => {
    write('CAPABILITIES-INDEX.md', '| Entry point | Key exports / assets | Runtime | Used by |\n|---|---|---|---|\n'
      + '| `@jini-ai/sample/picker` | `removedHelper` | universal | none yet |\n'
      + '| `@jini-ai/sample/gone` | asset | node | none yet |\n'
      + '\nSee `@jini-ai/nope`.\n');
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
      reason: expect.stringMatching(/@jini-ai\/sample exports "\.\/picker" but no CAPABILITIES\.md or CAPABILITIES-INDEX\.md table row starts with `@jini-ai\/sample\/picker`\. Add a row .*--suggest/),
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
      reason: expect.stringContaining('@jini-ai/sample is a public package but neither CAPABILITIES.md nor CAPABILITIES-INDEX.md names it'),
    }]);
    // A private package is internal: never required.
    expect(violations.some(violation => violation.reason.includes('@jini-ai/internal'))).toBe(false);
  });

  it('fails a subpath that does not exist, with its line and the manifest to check', () => {
    const violations = check(goodDoc + '| `@jini-ai/sample/gone` | Removed. | `x` | node | none yet |\n');
    expect(violations).toEqual([{
      rule: 'CAP-unknown-subpath', file: 'CAPABILITIES.md:12',
      reason: '`@jini-ai/sample/gone` is not an export of @jini-ai/sample: packages/sample/package.json has no "./gone" key in "exports". Remove the row, or rename it to the subpath that replaced it.',
    }]);
  });

  it('fails a package that does not exist', () => {
    const violations = check(goodDoc + '\nUse `@jini-ai/nope/thing`.\n');
    expect(violations).toEqual([{
      rule: 'CAP-unknown-package', file: 'CAPABILITIES.md:13',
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

  it('suggests a row from the entry source', () => {
    const picker = publicPackages({ repoRoot: root }).find(pkg => pkg.name === '@jini-ai/sample')!.entries.find(entry => entry.key === './picker')!;
    expect(suggestRow(picker)).toBe('| `@jini-ai/sample/picker` | `pickModel`, `reExported` | universal | <used by> |');
    expect(keyExportNames([{ name: 'LIMIT', typeOnly: false }, { name: 'Options', typeOnly: true }, { name: 'createThing', typeOnly: false }, { name: 'helper', typeOnly: false }]))
      .toEqual(['createThing', 'helper', 'LIMIT']);
  });
});
