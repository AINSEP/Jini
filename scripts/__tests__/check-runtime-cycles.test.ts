import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { runRuntimeCycleSelfTest } from '../lib/runtime-cycles-self-test.js';
import { REPO_ROOT } from '../lib/walk-imports.js';

it('flags value cycles and kept-import cycles, ignores type-only and test loops, and keeps the debt list shrink-only', () => {
  expect(runRuntimeCycleSelfTest()).toEqual([]);
}, 120_000);

it('finds no runtime module cycle in the real packages beyond the recorded debt', async () => {
  // The graph scan runs a synchronous subprocess. Keep it outside the test worker so the
  // worker can receive progress acknowledgments while the scan runs.
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { checkRuntimeCycles } from './scripts/check-runtime-cycles.ts';
    process.stdout.write(JSON.stringify(checkRuntimeCycles({ repoRoot: process.cwd() })));
  `], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 235_000 });
  expect(JSON.parse(stdout)).toEqual([]);
}, 240_000);
