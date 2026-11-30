import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createSourceCensus, renderSourceCensus, sourceCensusWarnings } from '../coverage-source-census.mjs';
import { mergeCoverage } from '../coverage-report.mjs';

const scratch: string[] = [];
afterEach(() => { for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true }); });

function rootFixture({ prefix = 'jini-source-census-' }: { prefix?: string }) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(root);
  return root;
}

function put({ root, path, text = 'export const value = 1;' }: { root: string; path: string; text?: string }) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function workspace({ root, name, test = true }: { root: string; name: string; test?: boolean }) {
  put({ root, path: `packages/${name}/package.json`, text: JSON.stringify({
    name: `@jini-ai/${name.replaceAll('/', '-')}`, scripts: test ? { test: 'vitest run' } : {},
  }) });
}

function coverageFixture({ path, empty = false }: { path: string; empty?: boolean }) {
  const loc = { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } };
  return { path, statementMap: empty ? {} : { 0: loc }, s: empty ? {} : { 0: 1 },
    fnMap: {}, f: {}, branchMap: empty ? {} : { 0: { type: 'if', line: 1, loc, locations: [loc, loc] } },
    b: empty ? {} : { 0: [1, 0] } };
}

it('lists excluded source trees and packages without test scripts instead of silently dropping them', () => {
  const root = rootFixture({});
  for (const name of ['chat', 'devops', 'agent-runtime']) workspace({ root, name });
  workspace({ root, name: 'future', test: false });
  const paths = ['chat/src/react/Pane.tsx', 'devops/src/source-control/push.ts',
    'agent-runtime/src/skills/example.mjs', 'agent-runtime/src/craft/example.jsx',
    'agent-runtime/src/types.d.ts', 'future/src/index.cts'];
  for (const path of paths) put({ root, path: `packages/${path}` });
  const census = createSourceCensus({ root, merged: mergeCoverage({ inputs: [] }), revision: 'test' });
  expect(census.packages.flatMap(pkg => pkg.files.map(file => file.path)).sort())
    .toEqual(paths.map(path => `packages/${path}`).sort());
  for (const file of census.packages.flatMap(pkg => pkg.files)) {
    expect(file.status).toBe('unmeasured');
    expect(file.axes).toEqual({ lines: null, branches: null, functions: null });
  }
  expect(census.packages.find(pkg => pkg.path === 'packages/future')?.testCommand).toBeNull();
});

it('assigns nested CMS forms to its own package and excludes test and generated code only', () => {
  const root = rootFixture({});
  for (const name of ['cms', 'cms/forms']) workspace({ root, name });
  for (const path of ['cms/src/forms/index.ts', 'cms/forms/src/index.ts', 'cms/forms/src/value.mts',
    'cms/forms/src/value.cjs', 'cms/forms/src/value.js', 'cms/forms/src/value.spec.tsx',
    'cms/forms/src/value.test.mjs', 'cms/forms/src/__tests__/helper.ts',
    'cms/forms/src/fixtures/example.ts', 'cms/forms/src/node_modules/vendor/index.js',
    'cms/forms/src/dist/generated.js', 'cms/forms/src/assets/readme.md']) {
    put({ root, path: `packages/${path}` });
  }
  const census = createSourceCensus({ root, merged: mergeCoverage({ inputs: [] }), revision: 'test' });
  expect(census.packages.map(pkg => ({ path: pkg.path, files: pkg.files.map(file => file.path) })))
    .toEqual([
      { path: 'packages/cms', files: ['packages/cms/src/forms/index.ts'] },
      { path: 'packages/cms/forms', files: ['packages/cms/forms/src/index.ts',
        'packages/cms/forms/src/value.cjs', 'packages/cms/forms/src/value.js', 'packages/cms/forms/src/value.mts'] },
    ]);
});

it('preserves observed axis counts and separates missing maps from empty executable maps', () => {
  const root = rootFixture({});
  workspace({ root, name: 'core' });
  for (const name of ['empty', 'missing', 'observed']) put({ root, path: `packages/core/src/${name}.ts` });
  const observed = coverageFixture({ path: 'src/observed.ts' });
  const empty = coverageFixture({ path: 'src/empty.ts', empty: true });
  const foreign = coverageFixture({ path: 'src/deleted.ts' });
  const merged = mergeCoverage({ inputs: [{ packageDir: 'packages/core', coverage: { observed, empty, foreign } }] });
  const census = createSourceCensus({ root, merged, revision: 'abc' });
  expect(census.packages[0]?.files).toEqual([
    { path: 'packages/core/src/empty.ts', status: 'empty-map', axes: { lines: null, branches: null, functions: null } },
    { path: 'packages/core/src/missing.ts', status: 'unmeasured', axes: { lines: null, branches: null, functions: null } },
    { path: 'packages/core/src/observed.ts', status: 'observed', axes: {
      lines: { total: 1, covered: 1, pct: 100 }, branches: { total: 2, covered: 1, pct: 50 }, functions: null,
    } },
  ]);
  expect(census.outsideCensus).toEqual(['packages/core/src/deleted.ts']);
  const rendered = renderSourceCensus({ census });
  expect(rendered).toContain('packages/core | 3 | 1 | 1 | 1 | 0');
  expect(rendered).toContain('packages/core/src/missing.ts | unmeasured | unmeasured | unmeasured | unmeasured');
  expect(rendered).toContain('packages/core/src/observed.ts | observed | 1/1 (100.0%) | 1/2 (50.0%) | no locations');
  expect(rendered).toContain('packages/core/src/deleted.ts');
  expect(rendered).toContain('empty-map is not an approved exception');
  expect(sourceCensusWarnings({ census })).toEqual([
    '1 source files have no coverage map; see coverage-source-census.md.',
    '1 source files have no executable locations in their maps; review before approving exceptions.',
  ]);
});

it('keeps commerce visible as held on every axis even when stale coverage is supplied', () => {
  const root = rootFixture({});
  workspace({ root, name: 'commerce' });
  put({ root, path: 'packages/commerce/src/index.ts' });
  const merged = mergeCoverage({ inputs: [{ packageDir: 'packages/commerce', coverage: {
    file: coverageFixture({ path: 'src/index.ts' }),
  } }] });
  const census = createSourceCensus({ root, merged, revision: 'test' });
  expect(census.packages[0]?.hold).toBe('Temporary owner commerce hold');
  expect(census.packages[0]?.files).toEqual([{ path: 'packages/commerce/src/index.ts', status: 'held',
    axes: { lines: null, branches: null, functions: null } }]);
  expect(renderSourceCensus({ census })).toContain('packages/commerce/src/index.ts | held | held | held | held');
  expect(sourceCensusWarnings({ census })).toEqual([]);
});

it('retains an empty package and escapes source names in Markdown tables', () => {
  const root = rootFixture({});
  workspace({ root, name: 'empty' });
  workspace({ root, name: 'core' });
  put({ root, path: 'packages/core/src/a|b.ts' });
  const census = createSourceCensus({ root, merged: mergeCoverage({ inputs: [] }), revision: 'test' });
  expect(census.packages.find(pkg => pkg.path === 'packages/empty')?.files).toEqual([]);
  const rendered = renderSourceCensus({ census });
  expect(rendered).toContain('packages/empty | 0 | 0 | 0 | 0 | 0');
  expect(rendered).toContain('packages/core/src/a&#124;b.ts | unmeasured');
  expect(rendered).toContain('Scope: package-owned src code');
});
