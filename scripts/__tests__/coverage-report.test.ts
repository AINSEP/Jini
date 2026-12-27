import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { coverageMatrix, lineRanges, main, mergeCoverage, readShardInputs, renderReports, writeReport } from '../coverage-report.mjs';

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
  expect(result.warnings).toEqual([
    'missing: missing shard status',
    'missing: no coverage for packages/memory',
    'bad: missing shard status',
    'bad: unreadable coverage for packages/other',
  ]);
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
  expect(writeReport({ root, input: join(root, 'missing'), output, revision: 'test' }, { summaryFile })).toBe(false);
  const full = readFileSync(join(output, 'coverage-report.md'), 'utf8');
  const summary = readFileSync(join(output, 'coverage-report-summary.md'), 'utf8');
  expect(full).toContain('NO COVERAGE DATA');
  expect(full).toContain('**PARTIAL REPORT:');
  expect(full).toContain('Files at 100/100/100: **0/0**');
  expect(full).toContain('no coverage for packages/future');
  expect(readFileSync(summaryFile, 'utf8')).toBe(`Earlier step\n${summary}`);
});

it('fails the report command when a shard crashes after producing coverage', () => {
  const root = temporaryRoot({ prefix: 'coverage-completeness-' });
  const input = join(root, 'input');
  const output = join(root, 'output');
  writeJson({ root, file: 'packages/core/package.json', value: { scripts: { test: 'vitest run' } } });
  const artifact = 'coverage-shard-group-1';
  writeJson({ root: input, file: `${artifact}/packages/core/coverage/coverage-final.json`,
    value: { file: fixture({ path: 'src/example.ts', hits: [1, 1] }) } });
  const statusFile = `${artifact}/coverage-shard-status.json`;
  const argv = ['report', input, output];
  writeJson({ root: input, file: statusFile, value: { id: 'group-1', buildOutcome: 'success', testOutcome: 'failure' } });

  expect(main({ argv, root, env: {} })).toBe(1);
  expect(readFileSync(join(output, 'coverage-report.md'), 'utf8')).toContain('**PARTIAL REPORT:');

  writeJson({ root: input, file: statusFile, value: { id: 'group-1', buildOutcome: 'success', testOutcome: 'success' } });
  expect(main({ argv, root, env: {} })).toBe(0);
});
