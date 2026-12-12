import { writeFileSync, mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const release = vi.hoisted(() => ({ check: vi.fn(), registry: vi.fn(), registryView: vi.fn(), command: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: release.registryView,
  execFileSync: release.command,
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
  release.command.mockReset();
});
afterEach(() => {
  process.argv = argv;
  vi.unstubAllEnvs();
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

it('includes the error name, message and stack in the release log', () => {
  const error = new TypeError('Catalog fixture mismatch');
  const output = formatPublishError(error);
  expect(output).toBe(error.stack);
  expect(output.split('\n')[0]).toBe('TypeError: Catalog fixture mismatch');
  expect(output).toMatch(/\n\s+at .*publish-pending-summary\.test\.ts/);
});

it('reports actual stable versions outside a selective plan and distinguishes pending changes', async () => {
  process.argv.push('--plan', '--only', 'core');
  release.registry.mockReturnValue(new Map(['core', 'chat'].map(short => {
    const name = `@jini-ai/${short}`;
    return [name, { dir: scratch, pkg: { name, version: '0.7.17' } }];
  })));
  release.registryView.mockImplementation((_command, args) => ({
    status: 0, stdout: JSON.stringify(args[1] === '@jini-ai/core@latest'
      ? { version: '0.7.16', versions: ['0.7.16'] } : '0.7.12'),
  }));
  await main();
  const notes = readFileSync(summary, 'utf8');
  expect(notes).toContain('| `@jini-ai/chat` | 0.7.12 | Unchanged |');
  expect(notes).toContain('| `@jini-ai/core` | 0.7.16 | Planned for 0.7.17 (latest) |');
  expect(notes).toContain('one copy of each in the lockfile');
  expect(notes).not.toContain('Moved to');
});

it('records only completed uploads as moved and queues those versions for propagation', async () => {
  const name = '@jini-ai/core';
  const version = '0.7.17';
  const uploads = join(scratch, 'published.txt');
  vi.stubEnv('JINI_PUBLISHED', uploads);
  release.registry.mockReturnValue(new Map([[name, { dir: scratch, pkg: { name, version } }]]));
  release.registryView.mockReturnValue({ status: 0, stdout: JSON.stringify({ version: '0.7.16', versions: ['0.7.16'] }) });
  release.command.mockImplementation((command, args) => {
    if (command === 'pnpm' && args[0] === 'pack') return writeFileSync(join(args[2], 'core.tgz'), '');
    if (command === 'tar' && args[0] === '-xzOf') return JSON.stringify({ name, version });
    if (command === 'tar' && args[0] === '-tzf') return 'package/package.json\n';
    if (command === 'npm' && args[0] === 'publish') return;
    throw new Error(`Unexpected command ${command}`);
  });
  await main();
  expect(readFileSync(summary, 'utf8')).toContain('| `@jini-ai/core` | 0.7.16 | Moved to 0.7.17 (latest) |');
  expect(readFileSync(uploads, 'utf8')).toBe('@jini-ai/core/0.7.17\n');
});
