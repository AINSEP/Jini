import type { SavedApiKey } from '@jini-ai/core/provider-keys';
import { once } from 'node:events';
import { fork } from 'node:child_process';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { FixedRootKeyKeyring } from '@jini-ai/platform/secrets';
import type { ProviderSecret } from '@jini-ai/agent-runtime/provider-env';
import { openComputerProviderKeys } from '../computer-provider-keys.js';
import { storage } from './computer-storage.js';

const local = { read: async (): Promise<ProviderSecret[]> => [], change: vi.fn() };
const desktop = { kind: 'desktop', singleUser: true, localOnly: true } as const;
const keyring = () => new FixedRootKeyKeyring({ hex: '42'.repeat(32), hkdfSalt: 'fixture' });
const value = 'fake-private-123456789xyz';
const chooseRemoval = async () => 'cancel' as const;
const folder = () => mkdtemp(join(tmpdir(), 'key-fixture-'));

it('defaults to app storage and does not access secure storage on servers or multi-user hosts', async () => {
  const osKeyring = vi.fn(async () => keyring());
  const home = await folder();
  const settings = { storage, local, appId: 'first', osKeyring, chooseRemoval };
  const result = await openComputerProviderKeys({ ...settings, host: desktop }, { home });
  expect(result.records).toBe(local);
  expect(result.status).toBe('app');
  for (const host of [{ ...desktop, kind: 'server' as const }, { ...desktop, singleUser: false }, { ...desktop, localOnly: false }]) {
    const refused = await openComputerProviderKeys({ ...settings, enabled: true, host }, { home });
    expect(refused.records).toBe(local);
    expect(refused.status).toBe('unsupported');
  }
  expect(osKeyring).not.toHaveBeenCalled();
  expect(await readdir(home)).toEqual([]);
});

it('reports unusable secure storage without a plaintext fallback', async () => {
  const home = await folder();
  const options = { storage, local, appId: 'first', enabled: true, host: desktop, chooseRemoval };
  const failed = await openComputerProviderKeys({ ...options, osKeyring: async () => { throw new Error(value); } }, { home });
  expect(failed.status).toBe('unavailable');
  expect(failed.records).toBe(local);
  expect(JSON.stringify(failed)).not.toContain(value);
  expect(await readdir(home)).toEqual([]);
  const opened = await openComputerProviderKeys({ ...options, osKeyring: async () => keyring() }, { home });
  expect(opened.status).toBe('computer');
  await opened.records.change(rows => [...rows, { id: 'one', providerId: 'example', baseUrl: 'https://example.test',
    savedAt: null, value, uses: ['chat'] }]);
  const wrong = await openComputerProviderKeys({ ...options, osKeyring: async () =>
    new FixedRootKeyKeyring({ hex: '55'.repeat(32), hkdfSalt: 'fixture' }) }, { home });
  expect(wrong.status).toBe('unavailable');
  expect(wrong.records).toBe(local);
  const files = await readdir(home, { recursive: true });
  expect(files.some(name => name.endsWith('.sealed'))).toBe(true);
  for (const name of files.filter(name => name.endsWith('.sealed'))) {
    expect(await readFile(join(home, name), 'utf8')).not.toMatch(/fake-private|9xyz|example.test/);
  }
  expect((await opened.records.read())[0]?.value).toBe(value);
});


interface State {
  keys: SavedApiKey[];
  chat: boolean;
  cli: boolean;
  prompts: number;
  approvals: number;
  localIntact: boolean;
  status: string;
}

function app(home: string, appId: string, mode = 'computer', expected = 'computer') {
  const child = fork(new URL('./computer-keys-process.ts', import.meta.url), [appId, home, mode],
    { execArgv: ['--import', 'tsx'], silent: true });
  const output: string[] = [];
  child.stdout?.on('data', data => output.push(String(data)));
  child.stderr?.on('data', data => output.push(String(data)));
  async function receive() {
    const [state] = await once(child, 'message');
    output.push(JSON.stringify(state));
    expect(state.status).toBe(expected);
    return state as State;
  }
  return {
    ready: receive(),
    async send(action: string, id?: string, scope?: string, approved = false) {
      const response = receive();
      child.send({ action, id, scope, approved });
      return response;
    },
    close() {
      child.kill();
      expect(output.join('')).not.toMatch(/fake-private|9xyz/);
    },
  };
}

async function withApps(run: (a: ReturnType<typeof app>, b: ReturnType<typeof app>) => Promise<void>) {
  const home = await folder();
  const a = app(home, 'first');
  const b = app(home, 'second');
  try {
    const initial = await Promise.all([a.ready, b.ready]);
    expect(initial.map(s => s.keys.map(k => k.id))).toEqual([['local-first'], ['local-second']]);
    await run(a, b);
  } finally { a.close(); b.close(); }
}

it('serializes concurrent process writes and keeps each app’s uses independent', () => withApps(async (a, b) => {
  await Promise.all([a.send('add'), b.send('add')]);
  const [first, second] = await Promise.all([a.send('list'), b.send('list')]);
  expect(first.keys).toHaveLength(3);
  expect(second.keys).toHaveLength(3);
  const offered = second.keys.find(row => row.shared && !row.uses.length)!;
  expect(offered).toBeDefined();
  expect(first.keys.find(row => row.id === offered.id)?.uses).toEqual(['chat', 'opencode']);
  await b.send('enable', offered.id);
  expect((await b.send('list')).keys.find(row => row.id === offered.id)?.uses).toEqual(['chat']);
  expect((await a.send('list')).keys.find(row => row.id === offered.id)?.uses).toEqual(['chat', 'opencode']);
}));

it('asks scope and approves only deletion everywhere across processes', () => withApps(async (a, b) => {
  const added = await a.send('add');
  const id = added.keys.find(row => row.shared)!.id;
  expect(added).toMatchObject({ chat: true, cli: true, sameCredential: true });
  expect(await b.send('list')).toMatchObject({ chat: false, cli: false });
  expect(await b.send('enable', id)).toMatchObject({ chat: true, cli: false });
  expect(await b.send('remove', id, 'cancel')).toMatchObject({ chat: true, prompts: 1, approvals: 0 });
  expect(await b.send('remove', id, 'here')).toMatchObject({ chat: false, cli: false, prompts: 2, approvals: 0 });
  expect(await a.send('list')).toMatchObject({ chat: true, cli: true });
  expect(await a.send('remove', id, 'everywhere')).toMatchObject({ chat: true, prompts: 1, approvals: 1 });
  expect(await a.send('remove', id, 'everywhere', true)).toMatchObject({ chat: false, prompts: 2, approvals: 2 });
  expect((await b.send('list')).keys.map(row => row.id)).toEqual(['local-second']);
}));

it('copies an existing key only by request without changing the original', () => withApps(async (a, b) => {
  const copied = await a.send('share', 'local-first');
  expect(copied.localIntact).toBe(true);
  expect(copied.keys).toHaveLength(2);
  const other = await b.send('list');
  expect(other.keys).toHaveLength(2);
  expect(other).toMatchObject({ chat: false, cli: false });
  const offered = other.keys.find(row => row.shared)!;
  expect(await b.send('enable', offered.id)).toMatchObject({ chat: true, cli: false, copiedValueMatches: true });
}));

it('keeps existing encrypted records when the OS temporarily cannot find its key', async () => {
  const home = await folder();
  const options = { storage, local, appId: 'first', enabled: true, host: desktop, chooseRemoval, osKeyring: async () => keyring() };
  const first = await openComputerProviderKeys(options, { home });
  await first.records.change(rows => [...rows, { id: 'stored', providerId: 'example', value,
    baseUrl: 'https://example.test', uses: ['chat'], savedAt: null }]);
  const intermittent = keyring();
  vi.spyOn(intermittent, 'derive').mockRejectedValueOnce(Object.assign(new Error(value), { code: 'ENOENT' }));
  const second = await openComputerProviderKeys({ ...options, osKeyring: async () => intermittent }, { home });
  expect(second.status).toBe('unavailable');
  expect((await first.records.read()).map(row => row.id)).toEqual(['stored']);
});

it.each([
  ['default', 'app'], ['multi', 'unsupported'], ['server', 'unsupported'], ['missing', 'unavailable'],
])('isolates an opted-in process from a %s process', async (mode, status) => {
  const home = await folder();
  const a = app(home, 'first');
  const b = app(home, 'second', mode, status);
  try {
    await Promise.all([a.ready, b.ready]);
    await a.send('add');
    expect((await b.send('list')).keys.map(row => row.id)).toEqual(['local-second']);
    const second = await b.send('add');
    expect(second.keys).toHaveLength(2);
    expect(second).toMatchObject({ chat: true, cli: true, sameCredential: true });
    expect((await a.send('list')).keys).toHaveLength(2);
  } finally { a.close(); b.close(); }
});

it('persists the second app’s own switches across process restarts', async () => {
  const home = await folder();
  const a = app(home, 'first');
  let b = app(home, 'second');
  try {
    await Promise.all([a.ready, b.ready]);
    const { keys } = await a.send('add');
    await b.send('enable', keys.find(key => key.shared)!.id);
    b.close();
    b = app(home, 'second');
    expect(await b.ready).toMatchObject({ chat: true, cli: false });
    expect(await a.send('list')).toMatchObject({ chat: true, cli: true });
  } finally { a.close(); b.close(); }
});
