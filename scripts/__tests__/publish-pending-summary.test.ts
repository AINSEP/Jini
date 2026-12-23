import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const release = vi.hoisted(() => ({ check: vi.fn(), registry: vi.fn(), registryView: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: release.registryView,
}));
vi.mock('../check-plugin-packages.js', () => ({ checkPluginReleaseConsistency: release.check }));
vi.mock('../lib/pack-jini-packages.js', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/pack-jini-packages.js')>(),
  discoverJiniPackages: release.registry,
}));
import { formatPublishError, main } from '../publish-pending.js';

let scratch: string; let summary: string;
const argv = process.argv;
const previousSummary = process.env.GITHUB_STEP_SUMMARY;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'jini-publish-summary-'));
  summary = join(scratch, 'summary.md');
  process.env.GITHUB_STEP_SUMMARY = summary;
  process.argv = ['node', 'publish-pending.ts'];
  release.check.mockReset().mockResolvedValue(undefined);
  release.registry.mockReset().mockReturnValue(new Map());
  release.registryView.mockReset();
});
afterEach(() => {
  process.argv = argv;
  if (previousSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
  else process.env.GITHUB_STEP_SUMMARY = previousSummary;
  rmSync(scratch, { recursive: true, force: true });
});

it('writes the step summary for a read-only publication plan', async () => {
  process.argv.push('--plan');
  await main();
  expect(existsSync(summary)).toBe(true);
  expect(readFileSync(summary, 'utf8')).toContain('npm publish');
  expect(release.check).not.toHaveBeenCalled();
});

it('writes a stopped result when release consistency fails before any upload', async () => {
  release.check.mockRejectedValue(new Error('Catalog fixture mismatch'));
  await expect(main()).rejects.toThrow('Catalog fixture mismatch');
  expect(existsSync(summary)).toBe(true);
  expect(readFileSync(summary, 'utf8')).toContain('stopped');
});


it('ignores prerelease-only exports even when the prerelease was published more recently', async () => {
  process.argv.push('--plan');
  const name = '@jini-ai/fixture';
  const stableExports = { './stable': './stable.js' };
  release.registry.mockReturnValue(new Map([[name, { dir: scratch, pkg: { name, version: '0.7.10', exports: stableExports } }]]));
  release.registryView.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({
    version: '0.7.8', versions: ['0.7.8', '0.7.9-next.1'], exports: stableExports,
    time: { '0.7.8': '2026-12-06T01:00:00Z', '0.7.9-next.1': '2026-12-07T01:00:00Z' },
  }) });

  await expect(main()).resolves.toBeUndefined();
  expect(release.registryView).toHaveBeenCalledTimes(1);
  expect(release.registryView).toHaveBeenCalledWith('npm', ['view', `${name}@latest`, 'version', 'versions', 'exports', '--json'], { encoding: 'utf8' });
  expect(readFileSync(summary, 'utf8')).toContain('planned: pending publication');
});

it('plans a first stable release when the package has only published under next', async () => {
  process.argv.push('--plan');
  const name = '@jini-ai/fixture';
  release.registry.mockReturnValue(new Map([[name, { dir: scratch, pkg: { name, version: '0.7.9' } }]]));
  release.registryView.mockReturnValueOnce({ status: 1, stderr: 'npm error code E404' })
    .mockReturnValueOnce({ status: 0, stdout: JSON.stringify(['0.7.9-next.1']) });

  await main();
  expect(readFileSync(summary, 'utf8')).toContain('planned: pending publication');
});

it.each(['publish', 'plan'])('refuses undocumented removals from stable latest before %s', async mode => {
  if (mode === 'plan') process.argv.push('--plan');
  const name = '@jini-ai/fixture';
  release.registry.mockReturnValue(new Map([[name, { dir: scratch, pkg: { name, version: '0.7.10' } }]]));
  release.registryView.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({
    version: '0.7.8', versions: ['0.7.8', '0.7.9-next.1'], exports: { './moved': './moved.js' },
    time: { '0.7.8': '2026-12-06T01:00:00Z', '0.7.9-next.1': '2026-12-07T01:00:00Z' },
  }) });

  await expect(main()).rejects.toThrow('@jini-ai/fixture/moved');
  expect(release.registryView).toHaveBeenCalledTimes(1);
  expect(release.check).not.toHaveBeenCalled();
});

it.each(['publish', 'plan'])('stops on a required dependency npm has never seen: %s', async mode => {
  if (mode === 'plan') process.argv.push('--plan');
  const name = '@jini-ai/fixture';
  const newcomer = '@jini-ai/newcomer';
  const optional = '@jini-ai/optional-newcomer';
  release.registry.mockReturnValue(new Map([
    [name, { dir: scratch, pkg: { name, version: '0.7.10', dependencies: { [newcomer]: 'workspace:^' },
      peerDependencies: { [optional]: '^0.7.0' }, peerDependenciesMeta: { [optional]: { optional: true } } } }],
    [newcomer, { dir: scratch, pkg: { name: newcomer, version: '0.7.10' } }],
    [optional, { dir: scratch, pkg: { name: optional, version: '0.7.10' } }],
  ]));
  release.registryView.mockImplementation((_command, args: string[]) => args[1]!.startsWith(`${name}@`)
    ? { status: 0, stdout: JSON.stringify({ version: '0.7.8', versions: ['0.7.8'] }) }
    : { status: 1, stderr: 'npm error code E404' });
  const line = `${name} depends on ${newcomer}, which has never been published`;

  if (mode === 'plan') await main();
  else await expect(main()).rejects.toThrow(line);

  const written = readFileSync(summary, 'utf8');
  expect(written).toContain(mode === 'plan' ? `would stop before any upload: ${line}` : 'stopped before completion');
  expect(written).not.toContain(`depends on ${optional}`);
  expect(release.check).not.toHaveBeenCalled();
});

it('includes the error name, message and stack in the release log', () => {
  const error = new TypeError('Catalog fixture mismatch');
  const output = formatPublishError(error);
  expect(output).toBe(error.stack);
  expect(output.split('\n')[0]).toBe('TypeError: Catalog fixture mismatch');
  expect(output).toMatch(/\n\s+at .*publish-pending-summary\.test\.ts/);
});
