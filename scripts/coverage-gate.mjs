/**
 * Runs `test:coverage` for each package named in CHANGED (a JSON array of directories).
 *
 *   CHANGED='["packages/core"]' node scripts/coverage-gate.mjs
 *
 * A failed test, a file that does not load, an unhandled error or a run without a usable result always
 * fails. Only a missed coverage threshold is forgiven, and only for a package listed in
 * scripts/coverage-below-threshold.json.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = dirname(fileURLToPath(import.meta.url));
export const reporter = join(scripts, 'lib/vitest-verdict-reporter.mjs');

/** `status` is the exit code of the run; `result` is what the reporter wrote, or null. */
export function verdict({ status, result, listed }) {
  const fail = reason => ({ outcome: 'failed', reason });
  if (!result?.state || !Array.isArray(result.failedFiles)) return fail('no usable Vitest result');
  const { state, failedTests, failedFiles, unhandledErrors, thresholdsMissed } = result;
  if (state !== 'passed' || failedTests !== 0 || failedFiles.length || unhandledErrors !== 0) {
    return fail(`${failedTests} failed tests, ${failedFiles.length} failed files, ${unhandledErrors} unhandled errors (run ${state})`);
  }
  if (status === 0) return { outcome: 'passed', reason: 'tests and thresholds passed' };
  if (!thresholdsMissed) return fail(`tests passed and no threshold was missed, but the run exited with ${status}`);
  return { outcome: listed ? 'forgiven' : 'failed', reason: 'coverage threshold missed' };
}

function readResult(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // Missing or cut short: the run did not get far enough to be trusted.
    return null;
  }
}

/** Returns the exit status of one package's coverage run. */
function pnpmCoverage({ root, dir, resultFile }) {
  // Naming a reporter drops Vitest's defaults, so the GitHub annotations are asked for again.
  const reporters = ['default', ...(process.env.GITHUB_ACTIONS ? ['github-actions'] : []), reporter];
  return spawnSync('pnpm', ['--dir', dir, 'run', 'test:coverage', ...reporters.map(name => `--reporter=${name}`)], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, JINI_VITEST_VERDICT: resultFile },
  }).status;
}

export function gate({ root, dirs, belowThreshold, run = pnpmCoverage, log = console.log }) {
  const scratch = mkdtempSync(join(tmpdir(), 'coverage-gate-'));
  const rows = [];
  try {
    for (const [index, dir] of dirs.entries()) {
      if (!JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')).scripts?.['test:coverage']) continue;
      const resultFile = join(scratch, `${index}.json`);
      const listed = belowThreshold.has(dir);
      log(`::group::${dir}`);
      const status = run({ root, dir, resultFile });
      const result = readResult(resultFile);
      const row = { dir, listed, result, ...verdict({ status, result, listed }) };
      rows.push(row);
      if (row.outcome === 'failed') log(`::error::Coverage failed: ${dir}: ${row.reason}`);
      if (row.outcome === 'forgiven') log(`::warning::${dir} was already under its coverage threshold; not failing on it`);
      if (row.outcome === 'passed' && listed) log(`::notice::${dir} passes now; remove it from scripts/coverage-below-threshold.json`);
      log('::endgroup::');
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  // Repeated together at the end so that every failure is visible without opening the groups.
  for (const { dir, outcome, reason, result } of rows) log(`${outcome.padEnd(8)} ${dir} (${result?.tests ?? '?'} tests): ${reason}`);
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(scripts, '..');
  const belowThreshold = new Set(JSON.parse(readFileSync(join(scripts, 'coverage-below-threshold.json'), 'utf8')).packages);
  const rows = gate({ root, dirs: JSON.parse(process.env.CHANGED ?? '[]'), belowThreshold });
  process.exit(rows.some(row => row.outcome === 'failed') ? 1 : 0);
}
