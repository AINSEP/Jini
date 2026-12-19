import { expect, test, vi } from 'vitest';
import { defineProviderEntry, MissingProviderPeerError, type ProviderEntry } from '../provider-entry.js';
import { ProviderRegistryError } from '../provider-registry.js';

const spec = {
  contract: 'demo', version: 1, capabilities: ['read'], credentialKeys: ['key'],
  load: async () => ({ hello: 'world' }),
};

test('rejects malformed metadata, flags and lifecycle methods before loading', () => {
  const load = vi.fn(spec.load);
  for (const bad of [
    { contract: ' ' }, { version: 0 }, { version: 1.1 }, { capabilities: ['a', 'a'] },
    { credentialKeys: [''] }, { load: null }, { remote: 'false' }, { dispose: true },
  ]) {
    expect(() => defineProviderEntry({ ...spec, load, ...bad } as ProviderEntry<unknown>)).toThrow(ProviderRegistryError);
  }
  expect(load).not.toHaveBeenCalled();
});

test('shares the actual promise, snapshots metadata and stays lazy until first use', async () => {
  const load = vi.fn(spec.load);
  const capabilities = ['read'];
  const entry = defineProviderEntry({ ...spec, capabilities, load });
  capabilities.push('write');
  expect(entry.capabilities).toEqual(['read']);
  expect(load).not.toHaveBeenCalled();
  const first = entry.load({});
  expect(entry.load({})).toBe(first);
  expect(await first).toEqual({ hello: 'world' });
  expect(entry.load({})).toBe(first);
  expect(load).toHaveBeenCalledTimes(1);
});

test('synchronous failures and rejected imports release the shared attempt', async () => {
  const failure = new Error('broken');
  const load = vi.fn(spec.load).mockImplementationOnce(() => { throw failure; })
    .mockRejectedValueOnce(Object.assign(new Error("Cannot find package '@vendor/sdk' imported from /private"), { code: 'ERR_MODULE_NOT_FOUND' }));
  const entry = defineProviderEntry({ ...spec, load });
  await expect(entry.load({})).rejects.toBe(failure);
  const missing = entry.load({});
  await expect(missing).rejects.toBeInstanceOf(MissingProviderPeerError);
  await expect(missing).rejects.toMatchObject({ packageName: '@vendor/sdk', message: 'Install @vendor/sdk to use this provider.' });
  expect(await entry.load({})).toEqual({ hello: 'world' });
  expect(load).toHaveBeenCalledTimes(3);
});

test('distinguishes CommonJS peers from missing local files', async () => {
  const missing = (name: string) => Object.assign(new Error(`Cannot find module '${name}'`), { code: 'MODULE_NOT_FOUND' });
  const local = missing('./local');
  const entry = defineProviderEntry({ ...spec, load: vi.fn(spec.load).mockRejectedValueOnce(local).mockRejectedValueOnce(missing('sdk/sub')) });
  await expect(entry.load({})).rejects.toBe(local);
  await expect(entry.load({})).rejects.toMatchObject({ packageName: 'sdk' });
});

test('aborted initialization can be retried and pre-abort wins even on a warm cache', async () => {
  const controller = new AbortController();
  const load = vi.fn(spec.load).mockImplementationOnce(() => new Promise(() => {}));
  const entry = defineProviderEntry({ ...spec, load });
  const pending = entry.load({ signal: controller.signal });
  await Promise.resolve();
  expect(load).toHaveBeenCalledWith({ signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  expect(await entry.load({})).toEqual({ hello: 'world' });
  await expect(entry.load({ signal: controller.signal })).rejects.toBe(controller.signal.reason);
  expect(load).toHaveBeenCalledTimes(2);
});
