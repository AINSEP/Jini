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
import { main } from '../publish-pending.js';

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


it.each(['publish', 'plan'])('refuses undocumented export removals before %s', async mode => {
  if (mode === 'plan') process.argv.push('--plan');
  const name = '@jini-ai/fixture';
  release.registry.mockReturnValue(new Map([[name, { dir: scratch, pkg: { name, version: '0.7.10' } }]]));
  release.registryView.mockReturnValueOnce({ status: 0, stdout: JSON.stringify({
    version: '0.7.8', versions: ['0.7.8', '0.7.9-next.1'],
    time: { '0.7.8': '2026-12-06T01:00:00Z', '0.7.9-next.1': '2026-12-07T01:00:00Z' },
  }) }).mockReturnValueOnce({ status: 0, stdout: JSON.stringify({
    version: '0.7.9-next.1', exports: { './moved': './moved.js' },
  }) });

  await expect(main()).rejects.toThrow('@jini-ai/fixture/moved');
  expect(release.registryView).toHaveBeenNthCalledWith(2, 'npm', ['view', `${name}@0.7.9-next.1`, 'version', 'exports', '--json'], { encoding: 'utf8' });
  expect(release.check).not.toHaveBeenCalled();
});
