import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { FixedRootKeyKeyring } from '@jini-ai/platform/secrets';
import type { ProviderSecret } from '@jini-ai/agent-runtime/provider-env';
import { openComputerProviderKeys } from '../store/computer-provider-keys.js';

const local = { read: async (): Promise<ProviderSecret[]> => [], change: vi.fn() };
const desktop = { kind: 'desktop', singleUser: true, localOnly: true } as const;
const keyring = () => new FixedRootKeyKeyring({ hex: '42'.repeat(32), hkdfSalt: 'fixture' });
const value = 'fake-private-123456789xyz';
const chooseRemoval = async () => 'cancel' as const;
const folder = () => mkdtemp(join(tmpdir(), 'key-fixture-'));

it('defaults to app storage and does not access secure storage on servers or multi-user hosts', async () => {
  const osKeyring = vi.fn(async () => keyring());
  const home = await folder();
  const settings = { local, appId: 'first', osKeyring, chooseRemoval };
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
  const options = { local, appId: 'first', enabled: true, host: desktop, chooseRemoval };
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
  for (const name of files.filter(name => name.endsWith('.sealed'))) {
    expect(await readFile(join(home, name), 'utf8')).not.toMatch(/fake-private|9xyz|example.test/);
  }
  expect((await opened.records.read())[0]?.value).toBe(value);
});
