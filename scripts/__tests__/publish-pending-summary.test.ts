import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const clock = vi.hoisted(() => ({ sleep: vi.fn() }));
vi.mock('node:timers/promises', () => ({ setTimeout: clock.sleep }));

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
import { formatPublishError, main, uploadDependencies } from '../publish-pending.js';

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
  release.pack.mockReset();
  release.upload.mockReset();
  // A pause takes no real time but moves the clock that the registry deadline reads.
  vi.useFakeTimers({ toFake: ['Date'] });
  clock.sleep.mockReset().mockImplementation(async (ms: number) => { vi.setSystemTime(Date.now() + ms); });
});
afterEach(() => {
  vi.useRealTimers();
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

it('reports packages excluded from a selective release plan', async () => {
  const selected = '@jini-ai/selected';
  const excluded = '@jini-ai/excluded';
  const version = '1.0.0';
  process.argv.push('--plan', '--only', selected);
  release.registry.mockReturnValue(new Map([selected, excluded].map(name => [name, { dir: scratch, pkg: { name, version } }])));
  release.registryView.mockReturnValue({ status: 0, stdout: JSON.stringify({ version, versions: [version] }) });

  await main();

  const notes = readFileSync(summary, 'utf8');
  expect(notes).toContain(`${selected}@${version}\` | skipped: already on npm`);
  expect(notes).toContain(`${excluded}@${version}\` | skipped: outside the release selection`);
  expect(release.registryView).toHaveBeenCalledTimes(1);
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

it.each(['publish', 'plan'])('names every never-published requirement until npm has them: %s', async mode => {
  if (mode === 'plan') process.argv.push('--plan');
  const [first, second, newcomer, base, optional] = ['first', 'second', 'newcomer', 'newcomer-base', 'optional-newcomer']
    .map(short => `@jini-ai/${short}`) as [string, string, string, string, string];
  const entry = (name: string, extra: object = {}) => [name, { dir: scratch, pkg: { name, version: '0.7.10', ...extra } }] as const;
  release.registry.mockReturnValue(new Map([
    entry(first, { dependencies: { [newcomer]: 'workspace:^' }, peerDependencies: { [optional]: '^0.7.0' },
      peerDependenciesMeta: { [optional]: { optional: true } } }),
    entry(second, { peerDependencies: { [newcomer]: '^0.7.0' } }),
    entry(newcomer, { dependencies: { [base]: 'workspace:^' } }),
    entry(base),
    entry(optional),
  ]));
  release.pack.mockImplementation(() => { throw new Error('Reached packing'); });
  const onNpm = new Set([first, second]);
  release.registryView.mockImplementation((_command, args: string[]) => onNpm.has(args[1]!.slice(0, args[1]!.lastIndexOf('@')))
    ? { status: 0, stdout: JSON.stringify({ version: '0.7.8', versions: ['0.7.8'] }) }
    : { status: 1, stderr: 'npm error code E404' });
  const lines = [`${newcomer} has never been published; needed by ${first}, ${second}`,
    `${base} has never been published; needed by ${newcomer}`];

  if (mode === 'plan') await main();
  else await expect(main()).rejects.toThrow(lines.join('\n'));

  const blocked = readFileSync(summary, 'utf8');
  expect(blocked).toContain(mode === 'plan' ? `would stop before any upload: ${lines[1]}` : 'stopped before completion');
  expect(blocked).not.toContain(`${optional} has never been published; needed`);
  expect(release.pack).not.toHaveBeenCalled();

  // Publishing by hand changes only what npm answers; the same command then gets past the check.
  onNpm.add(newcomer).add(base);
  rmSync(summary);
  if (mode === 'plan') await main();
  else await expect(main()).rejects.toThrow('Reached packing');

  expect(readFileSync(summary, 'utf8')).not.toContain('would stop before any upload');
});

it('includes the error name, message and stack in the release log', () => {
  const error = new TypeError('Catalog fixture mismatch');
  const output = formatPublishError(error);
  expect(output).toBe(error.stack);
  expect(output.split('\n')[0]).toBe('TypeError: Catalog fixture mismatch');
  expect(output).toMatch(/\n\s+at .*publish-pending-summary\.test\.ts/);
});

it('orders uploads by dependencies, optional dependencies and peers, leaving independent packages free', () => {
  const registry = new Map([
    ['top', { dir: scratch, pkg: { peerDependencies: { middle: '*' } } }],
    ['middle', { dir: scratch, pkg: { dependencies: { base: '*' }, optionalDependencies: { extra: '*' } } }],
    ['base', { dir: scratch, pkg: {} }],
    ['extra', { dir: scratch, pkg: {} }],
  ]);
  expect(Object.fromEntries(uploadDependencies(registry, [...registry.keys()]))).toEqual({
    top: ['middle'], middle: ['base', 'extra'], base: [], extra: [],
  });
  // `middle` is not being uploaded, so `top` still follows what `middle` needs.
  expect(Object.fromEntries(uploadDependencies(registry, ['top', 'base']))).toEqual({ top: ['base'], base: [] });
});

it.each([1, 2])('recovers from %i failed uploads without repeating successful uploads', async failures => {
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
    if (!spec.endsWith('@latest')) return registryVersion(published.has(id) ? '1.0.1' : undefined);
    return { status: 0, stdout: JSON.stringify({ versions: published.has(id) ? ['1.0.1'] : ['1.0.0'] }) };
  });
  release.pack.mockImplementation((cmd, args, options) => {
    if (cmd === 'pnpm') writeFileSync(join(args[2], 'packed.tgz'), options.cwd);
    else if (cmd === 'tar' && args[0] === '-tzf') return 'package/package.json';
    else if (cmd === 'tar' && args[0] === '-xzOf') {
      const id = readFileSync(args[1], 'utf8');
      const dependencies = id === 'last' ? { '@jini-ai/a': '*' } : {};
      return JSON.stringify({ name: '@jini-ai/' + id, version: '1.0.1', dependencies });
    } else throw new Error('Unexpected command');
  });
  release.upload.mockImplementation((_cmd, args) => {
    expect(release.check).toHaveBeenCalled();
    const id = readFileSync(args[1], 'utf8');
    if (id === 'last') expect(published).toContain('a');
    const fail = id === 'b' && attempts.filter(attempt => attempt === id).length < failures;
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
  if (failures === 2) {
    await expect(main()).rejects.toThrow('npm publish failed');
    expect(active).toBe(0);
    // `last` needs only `a`, so the failure of `b` does not hold it back.
    expect(attempts).toContain('last');
    const stopped = readFileSync(summary, 'utf8');
    expect(stopped).toContain('`@jini-ai/a@1.0.1` | published');
    expect(stopped).toContain('`@jini-ai/last@1.0.1` | published');
    expect(stopped).toContain('`@jini-ai/b@1.0.1` | failed: upload');
    await main();
    expect(readFileSync(summary, 'utf8')).toContain('skipped: already on npm');
  } else {
    await main();
  }
  expect(active).toBe(0);
  expect(peak).toBe(4);
  expect(attempts.sort()).toEqual([...names, ...Array<string>(failures).fill('b')].sort());
});

it('orders both payload distributions before publishing their catalog', () => {
  const catalog = '@jini-ai/plugin-catalog';
  const agents = '@jini-ai/agent-plugins';
  const providers = '@jini-ai/provider-plugins';
  const registry = new Map([catalog, agents, providers].map(name => [name, { dir: scratch, pkg: { name } }]));
  expect(publishOrder({ registry, names: [catalog] })).toEqual([agents, providers, catalog]);
  expect(Object.fromEntries(uploadDependencies(registry, [catalog, agents, providers]))).toEqual({
    [catalog]: [agents, providers], [agents]: [], [providers]: [],
  });
});

function registryVersion(value: unknown) {
  return value === undefined ? { status: 1, stderr: 'npm error code E404' } : { status: 0, stdout: JSON.stringify(value) };
}

function fixtureRelease(
  { packedDependencyOnly = false, secondDependency = false }: { packedDependencyOnly?: boolean; secondDependency?: boolean } = {},
) {
  const base = '@jini-ai/base';
  const other = '@jini-ai/other';
  const consumer = '@jini-ai/consumer';
  const dependencies = secondDependency ? [base, other] : [base];
  const manifests = new Map<string, { name: string; version: string; dependencies?: Record<string, string> }>([
    ...dependencies.map(name => [name, { name, version: '1.0.1' }] as const),
    [consumer, { name: consumer, version: '1.0.1', dependencies: Object.fromEntries(dependencies.map(name => [name, '^1.0.0'])) }],
  ]);
  vi.stubEnv('TMPDIR', scratch);
  release.registry.mockReturnValue(new Map([...manifests].map(([name, pkg]) => [
    name, { dir: name, pkg: packedDependencyOnly ? { name, version: pkg.version } : pkg },
  ])));
  release.pack.mockImplementation((cmd, args, options) => {
    if (cmd === 'pnpm') return writeFileSync(join(args[2], 'packed.tgz'), options.cwd);
    if (cmd === 'tar' && args[0] === '-xzOf') return JSON.stringify(manifests.get(readFileSync(args[1], 'utf8')));
    if (cmd === 'tar' && args[0] === '-tzf') return 'package/package.json';
    throw new Error('Unexpected command');
  });
  release.upload.mockImplementation(() => fakeUpload());
  return { base, other, consumer };
}

const slept = () => clock.sleep.mock.calls.map(([ms]) => ms as number);

function fakeUpload(error?: { code?: string; summary?: string }) {
  const child = Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { setEncoding: () => child.stdout }) });
  setImmediate(() => {
    if (error) child.stdout.emit('data', JSON.stringify({ error }));
    child.emit('close', error ? 1 : 0);
  });
  return child;
}

it('uploads a dependent without waiting for npm to show its dependency, then confirms both', async () => {
  const { base, consumer } = fixtureRelease({ packedDependencyOnly: true });
  const events: string[] = [];
  const reads = new Map<string, number>();
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    events.push(`read ${spec}`);
    reads.set(spec, (reads.get(spec) ?? 0) + 1);
    // The last upload of the release is waited for like any other.
    return registryVersion(spec === `${base}@1.0.1` || reads.get(spec) === 3 ? '1.0.1' : undefined);
  });
  release.upload.mockImplementation((_cmd, args) => {
    events.push(readFileSync(args[1], 'utf8'));
    return fakeUpload();
  });
  await main();
  expect(events).toEqual([base, consumer, `read ${base}@1.0.1`, ...Array<string>(3).fill(`read ${consumer}@1.0.1`)]);
  expect(readFileSync(summary, 'utf8')).toContain(`${consumer}@1.0.1\` | published`);
});

it('waits several minutes, with capped pauses, for a version it has just published', async () => {
  const { base, consumer } = fixtureRelease();
  const start = Date.now();
  const uploads: string[] = [];
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    return registryVersion(Date.now() - start >= 5 * 60_000 ? '1.0.1' : undefined);
  });
  release.upload.mockImplementation((_cmd, args) => {
    uploads.push(readFileSync(args[1], 'utf8'));
    return fakeUpload();
  });
  await main();
  expect(uploads).toEqual([base, consumer]);
  expect(slept().slice(0, 7)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  expect(Math.max(...slept())).toBe(30_000);
});

it('keeps waiting past ten minutes for a version npm shows late', async () => {
  fixtureRelease();
  const start = Date.now();
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    return registryVersion(Date.now() - start >= 20 * 60_000 ? '1.0.1' : undefined);
  });
  release.upload.mockImplementation(() => fakeUpload());
  await expect(main()).resolves.toBeUndefined();
});

it('gives up after thirty minutes and names every published version npm does not show', async () => {
  const { base, other, consumer } = fixtureRelease({ secondDependency: true });
  release.registryView.mockImplementation((_cmd, [, spec]) =>
    registryVersion(spec.endsWith('@latest') ? { versions: ['1.0.0'] } : undefined));
  const message = await main().then(() => '', (error: Error) => error.message);
  expect(message).toContain(`${base}@1.0.1`);
  expect(message).toContain(`${other}@1.0.1`);
  expect(message).toContain(`${consumer}@1.0.1`);
  expect(message).toContain('after 30 minutes. The publish itself went through, so a rerun is safe');
  expect(release.upload).toHaveBeenCalledTimes(3);
  expect(readFileSync(summary, 'utf8')).toContain(`${consumer}@1.0.1\` | not confirmed`);
  expect(slept().reduce((total, ms) => total + ms, 0)).toBe(30 * 60_000);
  // Both are read in every round, on one shared deadline.
  const reads = (name: string) => release.registryView.mock.calls.filter(([, args]) => args[1] === `${name}@1.0.1`).length;
  expect(reads(base)).toBe(slept().length + 1);
  expect(reads(other)).toBe(slept().length + 1);
});

it('confirms duplicate publications together and names all that stay hidden', async () => {
  const { base, other } = fixtureRelease({ secondDependency: true });
  process.argv.push('--only', `${base},${other}`);
  release.registryView.mockImplementation((_cmd, [, spec]) =>
    registryVersion(spec.endsWith('@latest') ? { versions: ['1.0.0'] } : undefined));
  release.upload.mockImplementation(() => fakeUpload({ code: 'EPUBLISHCONFLICT' }));
  const message = await main().then(() => '', (error: Error) => error.message);
  expect(message).toContain(`${base}@1.0.1`);
  expect(message).toContain(`${other}@1.0.1`);
  expect(slept().reduce((total, ms) => total + ms, 0)).toBe(30 * 60_000);
});

const npmError = (code: string) => ({ status: 1, stderr: `npm error code ${code}` });
const spawnTimeout = () => ({ status: null, stderr: '', error: Object.assign(new Error('spawnSync npm ETIMEDOUT'), { code: 'ETIMEDOUT' }) });

it('asks again after a lookup times out or the registry fails briefly', async () => {
  const { base, consumer } = fixtureRelease();
  const answers = [spawnTimeout(), npmError('E503'), registryVersion('1.0.1')];
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    return spec === `${base}@1.0.1` ? answers.shift() : registryVersion('1.0.1');
  });
  const uploads: string[] = [];
  release.upload.mockImplementation((_cmd, args) => {
    uploads.push(readFileSync(args[1], 'utf8'));
    return fakeUpload();
  });
  await main();
  expect(uploads).toEqual([base, consumer]);
  expect(slept()).toEqual([1_000, 2_000]);
});

it('stops at once on a registry error that asking again cannot fix', async () => {
  fixtureRelease();
  release.registryView.mockImplementation((_cmd, [, spec]) =>
    spec.endsWith('@latest') ? registryVersion({ versions: ['1.0.0'] }) : npmError('E403'));
  await expect(main()).rejects.toThrow('Could not read npm publication metadata');
  expect(slept()).toEqual([]);
  expect(release.upload).toHaveBeenCalledTimes(2);
  expect(readFileSync(summary, 'utf8')).toContain('consumer@1.0.1` | not confirmed');
});

it('names the registry error for a version whose last lookup failed, and only for that one', async () => {
  const { base, other, consumer } = fixtureRelease({ secondDependency: true });
  let otherReads = 0;
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    if (spec === `${consumer}@1.0.1`) return registryVersion('1.0.1');
    if (spec === `${other}@1.0.1` && ++otherReads > 1) return registryVersion(undefined);
    return npmError('E503');
  });
  const message = await main().then(() => '', (error: Error) => error.message);
  expect(message).toContain(`${base}@1.0.1 (last registry error: E503)`);
  expect(message).toContain(`${other}@1.0.1`);
  expect(message).not.toContain(`${other}@1.0.1 (last registry error`);
  expect(slept().reduce((total, ms) => total + ms, 0)).toBe(30 * 60_000);
});

it.each([undefined, '1.0.0'])('preflights a required dependency excluded by the filter (%s)', async version => {
  const { base, consumer } = fixtureRelease();
  process.argv.push('--only', consumer);
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    if (spec === `${consumer}@1.0.1`) return registryVersion('1.0.1');
    expect(spec).toBe(`${base}@^1.0.0`);
    return registryVersion(version);
  });
  if (version === undefined) {
    await expect(main()).rejects.toThrow('required publication is not visible');
    // Two for what npm has of the package and of its excluded dependency, then six for the version.
    expect(release.registryView).toHaveBeenCalledTimes(8);
    expect(release.upload).not.toHaveBeenCalled();
  } else {
    await main();
    expect(release.upload).toHaveBeenCalledTimes(1);
  }
});

it.each(['match', 'visible after failure', 'different integrity', 'different version', 'access denied'])(
  'handles duplicate publication with %s', async scenario => {
    const { base } = fixtureRelease();
    process.argv.push('--only', base);
    const integrity = `sha512-${createHash('sha512').update(base).digest('base64')}`;
    release.registryView.mockImplementation((_cmd, [, spec, ...fields]) => {
      if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
      expect(spec).toBe(`${base}@1.0.1`);
      if (!fields.includes('dist.integrity')) return registryVersion(scenario === 'visible after failure' ? '1.0.1' : undefined);
      return registryVersion({
        version: scenario === 'different version' ? '1.0.0' : '1.0.1',
        'dist.integrity': scenario === 'different integrity' ? 'sha512-different' : integrity,
      });
    });
    release.upload.mockImplementation(() => fakeUpload({ code: 'E403', summary: ['access denied', 'visible after failure'].includes(scenario)
      ? 'Permission denied' : 'You cannot publish over the previously published versions: 1.0.1.' }));
    if (scenario === 'match' || scenario === 'visible after failure') {
      await main();
      expect(release.upload).toHaveBeenCalledTimes(1);
      expect(readFileSync(summary, 'utf8')).toContain('skipped: matching version already on npm');
    } else if (scenario === 'access denied') {
      await expect(main()).rejects.toThrow('npm publish failed');
      expect(release.registryView).toHaveBeenCalledTimes(2);
      expect(release.upload).toHaveBeenCalledTimes(2);
    } else {
      await expect(main()).rejects.toThrow('duplicate publication does not match');
    }
  },
);

const stagedRefusal = { code: 'E409', summary: '409 Conflict - PUT https://registry.npmjs.org/@jini-ai%2fbase - Cannot publish over previously staged version "1.0.1".' };

/** A rerun while npm still hides `base`: it refuses the upload, then shows the version after three minutes. */
function hiddenThenShown(refusal: { code: string; summary: string }, shown: (base: string) => string) {
  const { base } = fixtureRelease();
  process.argv.push('--only', base);
  const start = Date.now();
  release.upload.mockImplementation(() => fakeUpload(refusal));
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    if (Date.now() - start < 3 * 60_000) return registryVersion(undefined);
    return registryVersion({ version: '1.0.1', 'dist.integrity': `sha512-${createHash('sha512').update(shown(base)).digest('base64')}` });
  });
  return base;
}

it('waits for a version npm refused as already staged, then accepts the same archive', async () => {
  const base = hiddenThenShown(stagedRefusal, name => name);
  await main();
  expect(release.upload).toHaveBeenCalledTimes(1);
  expect(readFileSync(summary, 'utf8')).toContain(`${base}@1.0.1\` | skipped: matching version already on npm`);
});

it('fails when the version npm refused as already staged turns out to be a different archive', async () => {
  const base = hiddenThenShown(stagedRefusal, () => 'another archive');
  await expect(main()).rejects.toThrow(`${base}@1.0.1: duplicate publication does not match the release archive`);
});

it.each([
  ['another conflict', { code: 'E409', summary: '409 Conflict - Failed to save packument. The previous version has not been fully processed.' }],
  ['the staged wording under another code', { ...stagedRefusal, code: 'E400' }],
])('still fails for %s', async (_name, refusal) => {
  hiddenThenShown(refusal, name => name);
  await expect(main()).rejects.toThrow('npm publish failed (1)');
  expect(release.upload).toHaveBeenCalledTimes(2);
  expect(slept()).toEqual([]);
});

/** A chain `base` -> `middle` -> `top`, with `free` and `onFree` beside it. */
function chainRelease() {
  const names = ['base', 'middle', 'top', 'free', 'on-free'].map(short => `@jini-ai/${short}`) as [string, string, string, string, string];
  const [base, middle, top, free, onFree] = names;
  const needs: Record<string, string> = { [middle]: base, [top]: middle, [onFree]: free };
  const manifest = (name: string) => ({ name, version: '1.0.1', ...(needs[name] ? { dependencies: { [needs[name]!]: '^1.0.1' } } : {}) });
  vi.stubEnv('TMPDIR', scratch);
  release.registry.mockReturnValue(new Map(names.map(name => [name, { dir: name, pkg: manifest(name) }])));
  release.pack.mockImplementation((cmd, args, options) => {
    if (cmd === 'pnpm') return writeFileSync(join(args[2], 'packed.tgz'), options.cwd);
    if (cmd === 'tar' && args[0] === '-xzOf') return JSON.stringify(manifest(readFileSync(args[1], 'utf8')));
    if (cmd === 'tar' && args[0] === '-tzf') return 'package/package.json';
    throw new Error('Unexpected command');
  });
  return { base, middle, top, free, onFree };
}

it('holds back only what depends on a failed upload, names it all, and confirms the rest', async () => {
  const { base, middle, top, free, onFree } = chainRelease();
  const uploads: string[] = [];
  release.upload.mockImplementation((_cmd, args) => {
    const name = readFileSync(args[1], 'utf8');
    uploads.push(name);
    return fakeUpload(name === base ? { code: 'E403', summary: 'Permission denied' } : undefined);
  });
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    return registryVersion(spec === `${base}@1.0.1` ? undefined : '1.0.1');
  });

  const message = await main().then(() => '', (error: Error) => error.message);

  expect(uploads.sort()).toEqual([base, base, free, onFree].sort());
  expect(message.split('\n')).toEqual([
    `${base}@1.0.1: npm publish failed (1)`,
    `${middle}@1.0.1: held back, needs ${base}@1.0.1, which was not uploaded`,
    `${top}@1.0.1: held back, needs ${middle}@1.0.1, which was not uploaded`,
  ]);
  const notes = readFileSync(summary, 'utf8');
  expect(notes).toContain(`${base}@1.0.1\` | failed: upload`);
  expect(notes).toContain(`${middle}@1.0.1\` | held back`);
  expect(notes).toContain(`${top}@1.0.1\` | held back`);
  expect(notes).toContain(`${free}@1.0.1\` | published`);
  expect(notes).toContain(`${onFree}@1.0.1\` | published`);
});

it('finishes a partial release on a rerun while accepted versions are still not visible', async () => {
  const { base, middle, top, free, onFree } = chainRelease();
  const start = Date.now();
  const earlier = [base, free, onFree];
  const integrity = (name: string) => `sha512-${createHash('sha512').update(name).digest('base64')}`;
  release.upload.mockImplementation((_cmd, args) => fakeUpload(
    earlier.includes(readFileSync(args[1], 'utf8')) ? { code: 'EPUBLISHCONFLICT' } : undefined,
  ));
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    const name = spec.slice(0, spec.lastIndexOf('@'));
    if (Date.now() - start < 3 * 60_000) return registryVersion(undefined);
    return registryVersion(earlier.includes(name) ? { version: '1.0.1', 'dist.integrity': integrity(name) } : '1.0.1');
  });

  await main();

  const notes = readFileSync(summary, 'utf8');
  for (const name of earlier) expect(notes).toContain(`${name}@1.0.1\` | skipped: matching version already on npm`);
  for (const name of [middle, top]) expect(notes).toContain(`${name}@1.0.1\` | published`);
});

it('fails for a different archive under an existing version while still confirming the others', async () => {
  const { base, middle, free } = chainRelease();
  release.upload.mockImplementation((_cmd, args) => fakeUpload(
    readFileSync(args[1], 'utf8') === base ? { code: 'EPUBLISHCONFLICT' } : undefined,
  ));
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    return registryVersion(spec === `${base}@1.0.1` ? { version: '1.0.1', 'dist.integrity': 'sha512-different' } : '1.0.1');
  });

  await expect(main()).rejects.toThrow(`${base}@1.0.1: duplicate publication does not match`);

  const notes = readFileSync(summary, 'utf8');
  expect(notes).toContain(`${base}@1.0.1\` | failed: npm holds a different archive`);
  expect(notes).toContain(`${middle}@1.0.1\` | published`);
  expect(notes).toContain(`${free}@1.0.1\` | published`);
});

it('stages check-only archives without making them eligible for upload', async () => {
  const { base, consumer } = fixtureRelease();
  vi.stubEnv('RELEASE_ARCHIVES', scratch);
  vi.stubEnv('GITHUB_REF_TYPE', 'branch');
  vi.stubEnv('PACKAGES', base);
  release.registryView.mockImplementation((_cmd, [, spec]) =>
    registryVersion(spec.endsWith('@latest') ? { versions: ['1.0.0'] } : '1.0.1'));
  const pack = release.pack.getMockImplementation()!;
  release.pack.mockImplementation((cmd, args, options) => {
    if (cmd !== 'npm') return pack(cmd, args, options);
    expect(args.slice(0, 3)).toEqual(['pack', '--offline', '--ignore-scripts']);
    expect(args.slice(7)).toEqual([consumer]);
    writeFileSync(join(args[6], 'jini-ai-consumer-1.0.1.tgz'), consumer);
  });

  process.argv.push('--stage', '--stage-checks');
  await main();
  expect(readFileSync(join(scratch, 'jini-ai-base-1.0.1.tgz'), 'utf8')).toBe(base);
  expect(readFileSync(join(scratch, 'check-only', 'jini-ai-consumer-1.0.1.tgz'), 'utf8')).toBe(consumer);
  expect(release.upload).not.toHaveBeenCalled();

  vi.stubEnv('PACKAGES', consumer);
  process.argv[2] = '--from-stage';
  await expect(main()).rejects.toThrow('release archive was not staged for upload');
  expect(release.upload).not.toHaveBeenCalled();

  vi.stubEnv('PACKAGES', base);
  await main();
  expect(release.upload).toHaveBeenCalledTimes(1);
  expect(release.pack.mock.calls.filter(([cmd]) => cmd === 'pnpm')).toHaveLength(1);
});

it('retains exclusions and unconfirmed packages when registry discovery stops', async () => {
  const selected = '@jini-ai/selected';
  const excluded = '@jini-ai/excluded';
  process.argv.push('--plan', '--only', selected);
  release.registry.mockReturnValue(new Map([selected, excluded].map(name => [name, { dir: scratch, pkg: { name, version: '1.0.0' } }])));
  release.registryView.mockImplementation(() => { throw new Error('registry unavailable'); });
  await expect(main()).rejects.toThrow('registry unavailable');
  const notes = readFileSync(summary, 'utf8');
  expect(notes).toContain('selected@1.0.0` | unconfirmed: release stopped');
  expect(notes).toContain('excluded@1.0.0` | skipped: outside the release selection');
});

it('summarizes a selection stopped by peer validation before registry access', async () => {
  const name = '@jini-ai/selected';
  process.argv.push('--plan', '--only', name);
  release.registry.mockReturnValue(new Map([[name, {
    dir: scratch, pkg: { name, version: '1.0.0', peerDependencies: { peer: 'invalid' } },
  }]]));
  await expect(main()).rejects.toThrow('invalid peer range');
  expect(release.registryView).not.toHaveBeenCalled();
  expect(readFileSync(summary, 'utf8')).toContain('selected@1.0.0` | unconfirmed: release stopped');
});

it('publishes the rest when npm does not confirm a package, then fails naming only the unconfirmed ones', async () => {
  const { base, other, consumer } = fixtureRelease({ secondDependency: true });
  release.registryView.mockImplementation((_cmd, [, spec]) => {
    if (spec.endsWith('@latest')) return registryVersion({ versions: ['1.0.0'] });
    return registryVersion(spec === `${other}@1.0.1` ? '1.0.1' : undefined);
  });
  const uploads: string[] = [];
  release.upload.mockImplementation((_cmd, args) => {
    uploads.push(readFileSync(args[1], 'utf8'));
    return fakeUpload();
  });
  const message = await main().then(() => '', (error: Error) => error.message);
  // `consumer` needs the hidden `base` and is still published.
  expect(uploads).toEqual([base, other, consumer]);
  expect(message).toContain(`npm did not confirm ${base}@1.0.1, ${consumer}@1.0.1 after 30 minutes`);
  expect(message).not.toContain(`${other}@1.0.1`);
  const notes = readFileSync(summary, 'utf8');
  expect(notes).toContain(`${other}@1.0.1\` | published`);
  expect(notes).toContain(`${base}@1.0.1\` | not confirmed`);
});
