import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gate, reporter, verdict } from '../coverage-gate.mjs';

const clean = { state: 'passed', tests: 3, failedTests: 0, failedFiles: [] as string[], unhandledErrors: 0, thresholdsMissed: false };
const broken = { ...clean, state: 'failed', failedTests: 1, failedFiles: ['a.test.js'] };

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'coverage-gate-test-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function write(file: string, text: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

/** Runs the gate over one package whose coverage run exits with `status` and leaves `result` behind. */
function gateOne({ status, result, listed }: { status: number; result?: object; listed: boolean }) {
  write('pkg/package.json', JSON.stringify({ scripts: { 'test:coverage': 'vitest run --coverage' } }));
  const lines: string[] = [];
  const [row] = gate({
    root,
    dirs: ['pkg'],
    belowThreshold: new Set(listed ? ['pkg'] : []),
    run: ({ resultFile }: { resultFile: string }) => {
      if (result) writeFileSync(resultFile, JSON.stringify(result));
      return status;
    },
    log: (line: string) => lines.push(line),
  });
  return { outcome: row.outcome, lines: lines.join('\n') };
}

it('passes a run in which everything passed', () => {
  expect(gateOne({ status: 0, result: clean, listed: false }).outcome).toBe('passed');
});

it('forgives a missed threshold on a listed package', () => {
  const run = gateOne({ status: 1, result: { ...clean, thresholdsMissed: true }, listed: true });
  expect(run.outcome).toBe('forgiven');
  expect(run.lines).toContain('::warning::pkg');
});

it('fails a missed threshold on an unlisted package', () => {
  const run = gateOne({ status: 1, result: { ...clean, thresholdsMissed: true }, listed: false });
  expect(run.outcome).toBe('failed');
  expect(run.lines).toContain('::error::Coverage failed: pkg: coverage threshold missed');
});

it('fails a failed test on a listed package', () => {
  expect(gateOne({ status: 1, result: broken, listed: true }).outcome).toBe('failed');
});

it('fails a run that left no result file, even one that exited cleanly', () => {
  expect(gateOne({ status: 1, listed: true }).outcome).toBe('failed');
  expect(gateOne({ status: 0, listed: true }).outcome).toBe('failed');
});

it.each([
  ['an unhandled error', { ...clean, state: 'failed', unhandledErrors: 1 }],
  ['an unhandled error in a run Vitest still calls passed', { ...clean, unhandledErrors: 1 }],
  ['a file that does not load', { ...clean, state: 'failed', failedFiles: ['a.test.js'] }],
  ['an interrupted run', { ...clean, state: 'interrupted' }],
  ['a result written before any test finished', { ...clean, state: null }],
])('fails %s on a listed package that also missed its threshold', (_name, result) => {
  expect(verdict({ status: 1, result: { ...result, thresholdsMissed: true }, listed: true }).outcome).toBe('failed');
});

it('fails a listed package that exits with an error Vitest does not explain', () => {
  expect(verdict({ status: 1, result: clean, listed: true }).outcome).toBe('failed');
});

const workspace = fileURLToPath(new URL('../..', import.meta.url));

/** A real coverage run of a two-file project, so that a Vitest upgrade cannot silently blind the reporter. */
function vitest({ test, threshold }: { test: string; threshold: number }) {
  write('src/sum.js', 'export const sum = (a, b) => a + b;\nexport const unused = () => 0;\n');
  write('src/sum.test.js', `import { sum } from './sum.js';\n${test}\n`);
  // A workspace package may read the whole workspace; the fixture needs that granted to load the reporter.
  write('vitest.config.mjs', `export default { server: { fs: { allow: [${JSON.stringify(workspace)}, ${JSON.stringify(root)}] } }, test: { globals: true, coverage: {
    provider: 'v8', include: ['src/sum.js'], reporter: ['json-summary'], thresholds: { functions: ${threshold} } } } };\n`);
  const resultFile = join(root, 'result.json');
  const { status, stdout, stderr } = spawnSync(process.execPath, [
    join(workspace, 'node_modules/vitest/vitest.mjs'), 'run', '--root', root,
    // The fixture sits outside the workspace, where the provider cannot be found by name.
    `--coverage.customProviderModule=${join(workspace, 'node_modules/@vitest/coverage-v8/dist/index.js')}`,
    '--coverage.provider=custom', '--coverage.enabled', `--reporter=${reporter}`,
  ], { cwd: root, encoding: 'utf8', env: { ...process.env, JINI_VITEST_VERDICT: resultFile } });
  expect(existsSync(resultFile), `${stdout}\n${stderr}`).toBe(true);
  return { status, result: JSON.parse(readFileSync(resultFile, 'utf8')) };
}

const passing = "it('adds', () => { expect(sum(1, 2)).toBe(3); });";

it('reads a missed threshold from a real Vitest run', () => {
  const run = vitest({ test: passing, threshold: 100 });
  expect(run.result).toMatchObject({ ...clean, tests: 1, thresholdsMissed: true });
  expect(verdict({ ...run, listed: true }).outcome).toBe('forgiven');
}, 60_000);

it('reads a met threshold from a real Vitest run', () => {
  const run = vitest({ test: passing, threshold: 50 });
  expect(run.status).toBe(0);
  expect(run.result).toMatchObject({ ...clean, tests: 1 });
}, 60_000);

it.each([
  ['a failed test', "it('adds', () => { expect(sum(1, 2)).toBe(4); });", { failedTests: 1, unhandledErrors: 0 }],
  ['a file that does not load', "import './missing.js';", { failedTests: 0, unhandledErrors: 0 }],
  ['an unhandled error', `${passing}\nit('leaks', () => { Promise.reject(new Error('leak')); });`, { failedTests: 0, unhandledErrors: 1 }],
])('reads %s from a real Vitest run', (_name, test, counts) => {
  const run = vitest({ test, threshold: 100 });
  expect(run.result).toMatchObject(counts);
  expect(verdict({ ...run, listed: true }).outcome).toBe('failed');
}, 60_000);
