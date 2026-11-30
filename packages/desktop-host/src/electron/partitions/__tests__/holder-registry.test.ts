import { describe, expect, it } from 'vitest';
import { createHolderRegistry, readHoldersStrict } from '../holder-registry.js';
import { FakeClock, FakeScheduler, MemoryFs } from './fakes.js';

const interlockDir = '/profile/partition-interlock';
const directory = `${interlockDir}/holders`;

function fixture() {
  const fs = new MemoryFs(), clock = new FakeClock(), scheduler = new FakeScheduler(clock);
  const process = { pid: 31, bootId: 'boot-3', hostname: 'test-host', isAlive: () => true, newToken: () => 'abc' };
  const registry = createHolderRegistry({ interlockDir, fs, process, clock });
  const read = () => readHoldersStrict({ interlockDir, fs, process, scheduler });
  return { fs, clock, registry, read };
}

describe('holder presence', () => {
  it('withdraws its own record on unregister without removing a sibling', async () => {
    const { fs, registry, read } = fixture();
    registry.register();
    const sibling = { v: 1, pid: 42, token: 'def', bootId: 'boot-3', hostname: 'test-host', profile: interlockDir,
      startedAt: 1700000000000, seq: 2, intents: ['site-b'], held: ['site-a'] };
    fs.writeFileSync({ path: `${directory}/42-def.json`, data: JSON.stringify(sibling) });
    expect(await read()).toMatchObject({ state: 'ok', value: [{ pid: 31 }, { pid: 42 }] });

    registry.unregister();
    expect(registry.registered).toBe(false);
    expect(await fs.readdir({ path: directory })).toEqual(['42-def.json']);
    expect(await read()).toEqual({ state: 'ok', value: [sibling] });
    registry.unregister();
    expect(await read()).toEqual({ state: 'ok', value: [sibling] });
  });

  it('drops a record that disappears between listing and reading without treating it as unreadable', async () => {
    const { fs, clock, registry, read } = fixture();
    registry.register();
    const file = `${directory}/31-abc.json`;
    fs.gate = async (op, target) => {
      if (op === 'read' && target === file) registry.unregister();
    };
    expect(await read()).toEqual({ state: 'ok', value: [] });
    expect(clock.mono()).toBe(0);
  });

  it('retries an unreadable holder once and does not report the profile as empty', async () => {
    const { fs, clock, registry, read } = fixture();
    registry.register();
    fs.failRead.add(`${directory}/31-abc.json`);
    expect(await read()).toEqual({ state: 'unknown', reason: 'holder 31-abc.json unreadable (EACCES)' });
    expect(clock.mono()).toBe(20);
  });

  it('distinguishes no holders directory from a directory that cannot be listed', async () => {
    const { fs, registry, read } = fixture();
    expect(await read()).toEqual({ state: 'ok', value: [] });
    registry.register();
    fs.failReaddir.add(directory);
    expect(await read()).toEqual({ state: 'unknown', reason: 'holders directory unreadable (EACCES)' });
  });
});

it.each([
  null, { v: 2 }, { pid: 32 }, { token: 'def' }, { bootId: 3 }, { hostname: null },
  { seq: null }, { intents: 'site-a' }, { intents: [1] }, { held: [false] },
])('a malformed holder %j fails the complete read closed after one retry', async patch => {
  const { fs, clock, registry, read } = fixture();
  registry.register();
  const file = `${directory}/31-abc.json`;
  const original = JSON.parse(await fs.readFile({ path: file }));
  fs.writeFileSync({ path: file, data: JSON.stringify(patch === null ? null : { ...original, ...patch }) });
  expect(await read()).toEqual({ state: 'unknown', reason: 'holder 31-abc.json malformed' });
  expect(clock.mono()).toBe(20);
});

it('keeps foreign-host holders but drops earlier-boot records without probing reused PIDs', async () => {
  const { fs, registry } = fixture();
  registry.register();
  const own = JSON.parse(await fs.readFile({ path: `${directory}/31-abc.json` }));
  const foreign = { ...own, pid: 42, token: 'def', hostname: 'remote-host', bootId: 'older-boot', held: ['site-a'] };
  fs.writeFileSync({ path: `${directory}/42-def.json`, data: JSON.stringify(foreign) });
  fs.writeFileSync({ path: `${directory}/43-fed.json`, data: JSON.stringify({ ...own, pid: 43, token: 'fed', bootId: 'older-boot' }) });
  fs.writeFileSync({ path: `${directory}/readme.txt`, data: 'ignored' });
  const probes: number[] = [];
  const result = await readHoldersStrict({ interlockDir, fs, scheduler: { sleep: async () => {}, every: () => ({ cancel() {} }) },
    process: { pid: 31, bootId: 'boot-3', hostname: 'test-host', newToken: () => 'abc', isAlive: ({ pid }) => { probes.push(pid); return true; } },
  });
  expect(result).toEqual({ state: 'ok', value: [own, foreign] });
  expect(probes).toEqual([]);
});

it('reports uncoded holder and directory failures without claiming an empty profile', async () => {
  const { fs, registry, read } = fixture();
  registry.register();
  fs.gate = async op => { if (op === 'read') throw new Error('storage offline'); };
  expect(await read()).toEqual({ state: 'unknown', reason: 'holder 31-abc.json unreadable (error)' });
  fs.gate = async op => { if (op === 'readdir') throw 'offline'; };
  expect(await read()).toEqual({ state: 'unknown', reason: 'holders directory unreadable (error)' });
});
