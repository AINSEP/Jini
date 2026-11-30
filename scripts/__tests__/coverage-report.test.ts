import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { coverageMatrix, lineRanges, mergeCoverage, readShardInputs, renderReports, writeReport } from '../coverage-report.mjs';

const scratch: string[] = [];
afterEach(() => { for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true }); });

function temporaryRoot({ prefix }: { prefix: string }) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(root);
  return root;
}

function writeJson({ root, file, value }: { root: string; file: string; value: unknown }) {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(value));
}

/** Source positions are stable across shards even when Istanbul's numeric IDs are reassigned. */
function fixture({ path, hits, offset = 0 }: { path: string; hits: number[]; offset?: number }) {
  const location = { start: { line: 2, column: 0 }, end: { line: 2, column: 10 } };
  return { path, statementMap: { [offset]: location }, s: { [offset]: hits[0] },
    fnMap: { [offset]: { name: 'example', decl: location, loc: location, line: 2 } }, f: { [offset]: hits[0] },
    branchMap: { [offset]: { type: 'if', line: 2, loc: location,
      locations: [location, { start: { line: 3, column: 0 }, end: { line: 3, column: 10 } }] } },
    b: { [offset]: hits } };
}

function mergedFixture({ path, hits, offset = 0 }: { path: string; hits: number[]; offset?: number }) {
  return { packageDir: 'packages/core', coverage: { [path]: fixture({ path, hits, offset }) } };
}

it('unions positive hits across runner roots and reassigned IDs without adding denominators', () => {
  const inputs = [
    mergedFixture({ path: '/runner-a/Jini/packages/core/src/example.ts', hits: [1, 0] }),
    mergedFixture({ path: '/runner-b/Jini/packages/core/src/example.ts', hits: [0, 1], offset: 10 }),
    mergedFixture({ path: 'src/never-loaded.ts', hits: [0, 0] }),
  ];
  const merged = mergeCoverage({ inputs });
  expect(merged.files().sort()).toEqual(['packages/core/src/example.ts', 'packages/core/src/never-loaded.ts']);
  const summary = merged.fileCoverageFor('packages/core/src/example.ts').toSummary().toJSON();
  expect(summary.lines).toMatchObject({ total: 1, covered: 1, pct: 100 });
  expect(summary.branches).toMatchObject({ total: 2, covered: 2, pct: 100 });
  expect(summary.functions).toMatchObject({ total: 1, covered: 1, pct: 100 });
  const rendered = renderReports({ merged, statuses: [], warnings: [], revision: 'test' });
  expect(rendered.full).toContain('Files at 100/100/100: **1/2**');
  expect(rendered.full).toContain('Files below 99% on any axis: **1**');
  expect(rendered.full).toContain('packages/core/src/never-loaded.ts | 0.0 | 0.0 | 0.0 | L 2 / B 2 / F example:2');
  expect(rendered.full).not.toContain('packages/core/src/example.ts |');
});

it('sorts every gap by path and puts only the 40 worst gaps in the summary', () => {
  const inputs = Array.from({ length: 42 }, (_, index) => mergedFixture({
    path: `src/file-${String(index).padStart(2, '0')}.ts`, hits: index === 0 ? [1, 0] : [0, 0],
  }));
  const rendered = renderReports({ merged: mergeCoverage({ inputs }),
    statuses: [{ id: 'red', testOutcome: 'failure', buildOutcome: 'success' }], warnings: [], revision: 'test' });
  const fullRows = rendered.full.split('\n').filter(line => line.startsWith('packages/core/'));
  const summaryRows = rendered.summary.split('\n').filter(line => line.startsWith('packages/core/'));
  expect(fullRows).toHaveLength(42);
  expect(summaryRows).toHaveLength(40);
  expect(fullRows[0]).toContain('file-00.ts | 100.0 | 50.0 | 100.0');
  expect(fullRows[41]).toContain('file-41.ts | 0.0 | 0.0 | 0.0');
  expect(summaryRows[0]).toContain('file-01.ts | 0.0 | 0.0 | 0.0');
  expect(rendered.summary).not.toContain('file-00.ts |');
  expect(rendered.summary).toContain('**1 shards had failing tests**');
});

it('compresses uncovered lines and keeps a rounded 100.0 gap in the full table', () => {
  expect(lineRanges({ lines: [8, 2, 3, 4, 2, 10] })).toBe('2-4,8,10');
  expect(lineRanges({ lines: [] })).toBe('-');
  const data = fixture({ path: 'src/tiny-gap.ts', hits: [1, 1] });
  data.b = { 0: [...Array.from({ length: 3000 }, () => 1), 0] };
  data.branchMap[0]!.locations = data.b[0]!.map(() => data.branchMap[0]!.loc);
  const rendered = renderReports({ merged: mergeCoverage({
    inputs: [{ packageDir: 'packages/core', coverage: { file: data } }],
  }), statuses: [], warnings: [], revision: 'test' });
  expect(rendered.full).toContain('Files at 100/100/100: **0/1**');
  expect(rendered.full).toContain('Files below 99% on any axis: **0**');
  expect(rendered.full).toContain('packages/core/src/tiny-gap.ts | 100.0 | 100.0 | 100.0 | L - / B 2 / F -');
});

it('discovers new workspace suites, includes nested forms, and splits only the three largest suites', () => {
  const root = temporaryRoot({ prefix: 'jini-coverage-plan-' });
  for (const name of ['admin', 'cms', 'ui', 'core', 'future', 'commerce', 'cms/forms']) {
    writeJson({ root, file: `packages/${name}/package.json`, value: { scripts: { test: 'vitest run' } } });
  }
  writeJson({ root, file: 'packages/build-only/package.json', value: { scripts: { build: 'tsc' } } });
  const { include } = coverageMatrix({ root });
  expect(include.filter(shard => shard.packages.includes('packages/admin')).map(shard => shard.partition))
    .toEqual(['1/4', '2/4', '3/4', '4/4']);
  const paths = include.flatMap(shard => shard.packages);
  expect(paths.filter(path => path === 'packages/core')).toHaveLength(1);
  expect(paths.filter(path => path === 'packages/cms/forms')).toHaveLength(1);
  expect(paths).toContain('packages/future');
  expect(paths).not.toContain('packages/commerce');
  expect(paths).not.toContain('packages/build-only');
  expect(new Set(include.map(shard => shard.id)).size).toBe(include.length);
});

it('retains red-run coverage and reports missing artifacts and unreadable coverage explicitly', () => {
  const input = temporaryRoot({ prefix: 'jini-coverage-input-' });
  writeJson({ root: input, file: 'coverage-shard-red/coverage-shard-status.json',
    value: { id: 'red', testOutcome: 'failure', buildOutcome: 'success' } });
  writeJson({ root: input, file: 'coverage-shard-red/packages/core/coverage/coverage-final.json',
    value: { file: fixture({ path: 'src/example.ts', hits: [1, 0] }) } });
  const corrupt = join(input, 'coverage-shard-bad/packages/other/coverage/coverage-final.json');
  mkdirSync(dirname(corrupt), { recursive: true }); writeFileSync(corrupt, '{');
  const result = readShardInputs({ input, expected: [
    { id: 'red', packages: ['packages/core'] }, { id: 'missing', packages: ['packages/memory'] },
    { id: 'bad', packages: ['packages/other'] },
  ] });
  expect(result.inputs).toHaveLength(1);
  expect(result.warnings).toEqual(['missing: no coverage for packages/memory', 'bad: unreadable coverage for packages/other']);
  const rendered = renderReports({ ...result, merged: mergeCoverage(result), revision: 'red-run' });
  expect(rendered.full).toContain('**1 shards had failing tests**');
  expect(rendered.full).toContain('Shards with tests not completed: **2/3**');
  expect(rendered.full).toContain('packages/core/src/example.ts | 100.0 | 50.0 | 100.0');
});

it('writes both artifacts and appends the same summary even when every shard is missing', () => {
  const root = temporaryRoot({ prefix: 'jini-coverage-empty-' });
  writeJson({ root, file: 'packages/future/package.json', value: { scripts: { test: 'vitest run' } } });
  const output = join(root, 'output'); const summaryFile = join(root, 'step-summary.md');
  writeFileSync(summaryFile, 'Earlier step\n');
  writeReport({ root, input: join(root, 'missing'), output, revision: 'test' }, { summaryFile });
  const full = readFileSync(join(output, 'coverage-report.md'), 'utf8');
  const summary = readFileSync(join(output, 'coverage-report-summary.md'), 'utf8');
  expect(full).toContain('NO COVERAGE DATA');
  expect(full).toContain('**PARTIAL REPORT:');
  expect(full).toContain('Files at 100/100/100: **0/0**');
  expect(full).toContain('no coverage for packages/future');
  expect(readFileSync(summaryFile, 'utf8')).toBe(`Earlier step\n${summary}`);
});

it('writes the source census and marks a green shard partial when source was excluded', () => {
  const root = temporaryRoot({ prefix: 'jini-coverage-blind-spot-' });
  writeJson({ root, file: 'packages/future/package.json', value: { scripts: { test: 'vitest run' } } });
  const sourceDir = join(root, 'packages/future/src');
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(join(sourceDir, 'observed.ts'), 'export const observed = 1;');
  writeFileSync(join(sourceDir, 'excluded.ts'), 'export const excluded = 1;');
  const input = join(root, 'input');
  writeJson({ root: input, file: 'coverage-shard-packages-future/coverage-shard-status.json',
    value: { id: 'packages-future', testOutcome: 'success', buildOutcome: 'success' } });
  writeJson({ root: input, file: 'coverage-shard-packages-future/packages/future/coverage/coverage-final.json',
    value: { file: fixture({ path: 'src/observed.ts', hits: [1, 1] }) } });
  const output = join(root, 'output');
  writeReport({ root, input, output, revision: 'test' });
  const report = readFileSync(join(output, 'coverage-report.md'), 'utf8');
  expect(report).toContain('**PARTIAL REPORT:');
  expect(report).toContain('1 source files have no coverage map');
  const census = JSON.parse(readFileSync(join(output, 'coverage-source-census.json'), 'utf8'));
  expect(census.revision).toBe('test');
  expect(census.packages[0].files.map((file: { path: string; status: string }) => [file.path, file.status]))
    .toEqual([['packages/future/src/excluded.ts', 'unmeasured'], ['packages/future/src/observed.ts', 'observed']]);
  expect(readFileSync(join(output, 'coverage-source-census.md'), 'utf8'))
    .toContain('packages/future | 2 | 1 | 1 | 0 | 0');
});

it('writes file-and-axis exception evidence without forgiving gaps in a green shard', () => {
  const root = temporaryRoot({ prefix: 'jini-coverage-exception-review-' });
  writeJson({ root, file: 'packages/future/package.json', value: { scripts: { test: 'vitest run' } } });
  mkdirSync(join(root, 'packages/future/src'), { recursive: true });
  writeFileSync(join(root, 'packages/future/src/example.ts'), 'export const value = 1;');
  mkdirSync(join(root, 'development'), { recursive: true });
  writeFileSync(join(root, 'development/coverage-exceptions.md'),
    'future/src/example.ts:2 | EXCEPTION | sort tie-breaker | unique ids\n');
  const input = join(root, 'input');
  writeJson({ root: input, file: 'coverage-shard-packages-future/coverage-shard-status.json',
    value: { id: 'packages-future', testOutcome: 'success', buildOutcome: 'success' } });
  writeJson({ root: input, file: 'coverage-shard-packages-future/packages/future/coverage/coverage-final.json',
    value: { file: fixture({ path: 'src/example.ts', hits: [1, 0] }) } });
  const output = join(root, 'output');
  writeReport({ root, input, output, revision: 'test' });
  const report = readFileSync(join(output, 'coverage-report.md'), 'utf8');
  expect(report).toContain('**PARTIAL REPORT:');
  expect(report).toContain('3 exception file/axis records need review');
  expect(report).toContain('exception evidence need review');
  expect(report).toContain('Files at 100/100/100: **0/1**');
  expect(report).toContain('packages/future/src/example.ts | 100.0 | 50.0 | 100.0 | L - / B 2 / F -');
  const review = JSON.parse(readFileSync(join(output, 'coverage-exception-review.json'), 'utf8'));
  expect(review.records.map((record: { axis: string; status: string }) => [record.axis, record.status]))
    .toEqual([['lines', 'pending-review'], ['branches', 'pending-review'], ['functions', 'pending-review']]);
  expect(review.issues).toEqual([]);
  expect(review.records[1].coverage).toEqual({ state: 'observed', total: 2, covered: 1,
    uncovered: [{ id: '0', arm: 1, location: { start: { line: 3, column: 0 }, end: { line: 3, column: 10 } } }] });
  expect(readFileSync(join(output, 'coverage-exception-review.md'), 'utf8'))
    .toContain('No exceptions are applied to coverage totals');
});

it('reports missing and unreadable exception ledgers without losing measured artifacts', () => {
  const root = temporaryRoot({ prefix: 'jini-coverage-ledger-unavailable-' });
  writeJson({ root, file: 'packages/future/package.json', value: { scripts: { test: 'vitest run' } } });
  const input = join(root, 'input'); const output = join(root, 'output');
  writeReport({ root, input, output, revision: 'missing' });
  expect(readFileSync(join(output, 'coverage-report.md'), 'utf8'))
    .toContain('Exception ledger is missing: development/coverage-exceptions.md');
  // A directory at the ledger path is a portable read failure, even when running as root.
  mkdirSync(join(root, 'development/coverage-exceptions.md'), { recursive: true });
  writeReport({ root, input, output, revision: 'unreadable' });
  expect(readFileSync(join(output, 'coverage-report.md'), 'utf8'))
    .toContain('Exception ledger could not be read: development/coverage-exceptions.md');
  const review = JSON.parse(readFileSync(join(output, 'coverage-exception-review.json'), 'utf8'));
  expect(review.records).toEqual([]);
  expect(review.issues).toHaveLength(1);
  expect(review.issues[0].evidence.path).toBe('development/coverage-exceptions.md');
});
