import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const release = vi.hoisted(() => ({ check: vi.fn(), registry: vi.fn(), registryView: vi.fn(), pack: vi.fn(), upload: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: release.registryView,
  execFileSync: release.pack,
  spawn: release.upload,
}));
vi.mock('../check-plugin-packages.js', () => ({ checkPluginReleaseConsistency: release.check }));
vi.mock('../lib/pack-jini-packages.js', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/pack-jini-packages.js')>(),
  discoverJiniPackages: release.registry,
}));
import { publishOrder } from '../lib/pack-jini-packages.js';
import { formatPublishError, main, publicationLevels } from '../publish-pending.js';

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
  vi.unstubAllEnvs();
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

it('includes the error name, message and stack in the release log', () => {
  const error = new TypeError('Catalog fixture mismatch');
  const output = formatPublishError(error);
  expect(output).toBe(error.stack);
  expect(output.split('\n')[0]).toBe('TypeError: Catalog fixture mismatch');
  expect(output).toMatch(/\n\s+at .*publish-pending-summary\.test\.ts/);
});

it('groups independent packages and respects dependencies, optional dependencies and peers', () => {
  const registry = new Map([
    ['top', { dir: scratch, pkg: { peerDependencies: { middle: '*' } } }],
    ['middle', { dir: scratch, pkg: { dependencies: { base: '*' }, optionalDependencies: { extra: '*' } } }],
    ['base', { dir: scratch, pkg: {} }],
    ['extra', { dir: scratch, pkg: {} }],
  ]);
  expect(publicationLevels(registry, [...registry.keys()])).toEqual([['base', 'extra'], ['middle'], ['top']]);
  expect(publicationLevels(registry, ['top', 'base'])).toEqual([['base'], ['top']]);
});

it('drains a failed level and resumes from registry state without repeating successful uploads', async () => {
  const roots = ['a', 'b', 'c', 'd', 'e'];
  const names = [...roots, 'last'];
  const published = new Set<string>();
  const attempts: string[] = [];
  let active = 0;
  let peak = 0;
  vi.stubEnv('RELEASE_ARCHIVES', scratch);
  vi.stubEnv('TMPDIR', scratch);
  vi.stubEnv('GITHUB_REF_TYPE', 'tag');
  vi.stubEnv('GITHUB_REF_NAME', 'release-test.only.' + names.join('.'));
  release.registry.mockReturnValue(new Map(names.map(id => {
    const name = '@jini-ai/' + id;
    const dependencies = id === 'last' ? { '@jini-ai/a': '*' } : {};
    return [name, { dir: id, pkg: { name, version: '1.0.1', dependencies } }];
  })));
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    const id = spec.split('/')[1].split('@')[0];
    return { status: 0, stdout: JSON.stringify({ versions: published.has(id) ? ['1.0.1'] : ['1.0.0'] }) };
  });
  release.pack.mockImplementation((cmd, args, options) => {
    if (cmd === 'pnpm') writeFileSync(join(args[2], 'packed.tgz'), options.cwd);
    else if (cmd === 'tar') return args[0] === '-tzf' ? 'package/package.json' : '{}';
    else throw new Error('Unexpected command');
  });
  release.upload.mockImplementation((_cmd, args) => {
    expect(release.check).toHaveBeenCalled();
    const id = readFileSync(args[1], 'utf8');
    if (id === 'last') expect([...published].sort()).toEqual(roots);
    const fail = id === 'b' && !attempts.includes(id);
    attempts.push(id);
    peak = Math.max(peak, ++active);
    const child = new EventEmitter();
    setImmediate(() => {
      active--;
      if (!fail) published.add(id);
      child.emit('close', fail ? 1 : 0);
    });
    return child;
  });
  process.argv.push('--stage');
  await main();
  expect(attempts).toEqual([]);
  process.argv[2] = '--from-stage';
  await expect(main()).rejects.toThrow('npm publish failed');
  expect(active).toBe(0);
  expect(peak).toBe(4);
  expect(attempts).not.toContain('last');
  await main();
  expect(attempts.sort()).toEqual([...names, 'b'].sort());
  expect(readFileSync(summary, 'utf8')).toContain('skipped: already on npm');
});

it('orders both payload distributions before publishing their catalog', () => {
  const catalog = '@jini-ai/plugin-catalog';
  const agents = '@jini-ai/agent-plugins';
  const providers = '@jini-ai/provider-plugins';
  const registry = new Map([catalog, agents, providers].map(name => [name, { dir: scratch, pkg: { name } }]));
  expect(publishOrder({ registry, names: [catalog] })).toEqual([agents, providers, catalog]);
  expect(publicationLevels(registry, [catalog, agents, providers])).toEqual([[agents, providers], [catalog]]);
});
