import { expect, test, vi } from 'vitest';
import {
  defineProviderEntry, MissingProviderPeerError, providerEntryValidator, resourcePort, selectProvider,
  type OperationPort, type ResourcePort,
} from '../provider-entry.js';
import { createProviderRegistry, providerOk, ProviderRegistryError } from '../provider-registry.js';

const read = async () => providerOk({ value: 'world' });
const port = { kind: 'operation', methods: ['read'] } as const;
const spec = {
  port,
  contract: 'demo', version: 1, capabilities: ['read'], credentialKeys: ['key'],
  load: async () => ({ read }),
};

test('rejects malformed metadata, flags and lifecycle methods before loading', () => {
  const load = vi.fn(spec.load);
  for (const bad of [
    { port: undefined }, { port: { kind: 'other', methods: ['read'] } },
    { port: { kind: 'operation', methods: [] } }, { port: { kind: 'resource', methods: ['read'] } },
    { port: { kind: 'operation', methods: ['read', 'read'] } },
    { contract: ' ' }, { version: 0 }, { version: 1.1 }, { capabilities: ['a', 'a'] },
    { credentialKeys: [''] }, { load: null }, { remote: 'false' }, { dispose: true },
  ]) {
    expect(() => defineProviderEntry({ ...spec, load, ...bad } as typeof spec)).toThrow(ProviderRegistryError);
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
  expect(await first).toEqual({ read });
  expect(await (await first).read()).toEqual({ status: 'ok', value: 'world' });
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
  expect(await entry.load({})).toEqual({ read });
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
  expect(await entry.load({})).toEqual({ read });
  await expect(entry.load({ signal: controller.signal })).rejects.toBe(controller.signal.reason);
  expect(load).toHaveBeenCalledTimes(2);
});

test('derives lazy presence checks from the frozen method list and retries malformed loads', async () => {
  const methods: ('read' | 'write')[] = ['read', 'write'];
  const valid = { read, write: async () => providerOk({ value: true }) } satisfies OperationPort<'read' | 'write'>;
  const load = vi.fn(async () => valid)
    .mockResolvedValueOnce({ read, write: null } as unknown as typeof valid)
    .mockResolvedValueOnce({ read } as typeof valid);
  const provider = defineProviderEntry({ ...spec, port: { kind: 'operation', methods }, load });
  methods.pop();
  expect(provider.port.methods).toEqual(['read', 'write']);
  expect(load).not.toHaveBeenCalled();
  await expect(provider.load({})).rejects.toThrow('Missing provider method write.');
  await expect(provider.load({})).rejects.toThrow('Missing provider method write.');
  expect(await provider.load({})).toBe(valid);
  expect(load).toHaveBeenCalledTimes(3);
});

test('a resource uses the same registration, selection and lazy cache, then mounts synchronously', async () => {
  const updates: string[] = [];
  const destroy = vi.fn();
  const onError = vi.fn();
  const resource: ResourcePort<string> = {
    mount(initial, options) {
      updates.push(initial);
      return {
        update(next) {
          if (next === '') options.onError(new Error('empty'));
          else updates.push(next);
        },
        destroy,
      };
    },
  };
  const load = vi.fn(async () => resource);
  const provider = defineProviderEntry({ ...spec, port: resourcePort, load });
  const definition = { id: 'viewer', provider };
  const registry = createProviderRegistry<typeof provider>({ contract: 'demo' }, {
    seed: [definition], validate: providerEntryValidator({ contract: 'demo', port: resourcePort }),
  });
  expect(registry.contribute({ definition, pluginId: 'other' })).toBe(false);
  expect(registry.refusals()[0]?.code).toBe('duplicate');
  const result = await selectProvider(registry, { credentialsPresent: new Set(['key']) });
  if (result.status !== 'ok') throw new Error(result.error.message);
  expect(result.value.id).toBe('viewer');
  expect(load).not.toHaveBeenCalled();
  const pending = result.value.provider.load({});
  expect(provider.load({})).toBe(pending);
  const handle = (await pending).mount('first', { onError });
  handle.update('second');
  handle.update('');
  handle.destroy();
  expect(updates).toEqual(['first', 'second']);
  expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('empty'));
  expect(destroy).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
});

test('registration rejects invalid ids, incomplete metadata and substituted method lists without loading', () => {
  const load = vi.fn(spec.load);
  const provider = defineProviderEntry({ ...spec, load });
  const registry = createProviderRegistry<typeof provider>({ contract: 'demo' }, {
    validate: providerEntryValidator({ contract: 'demo', port }),
  });
  const definition = { id: 'valid', provider };
  for (const bad of [
    { ...definition, id: 'bad-id' },
    { ...definition, provider: { ...provider, credentialKeys: [''] } },
    { ...definition, provider: { ...provider, load: null } },
    { ...definition, provider: { ...provider, port: resourcePort } },
    { ...definition, provider: { ...provider, port: { kind: 'operation', methods: ['other'] } } },
    { ...definition, provider: { ...provider, port: { kind: 'operation', methods: ['read', 'other'] } } },
  ]) {
    const invalid = bad as typeof definition;
    expect(() => registry.register({ definition: invalid })).toThrow(ProviderRegistryError);
    expect(registry.contribute({ definition: invalid, pluginId: 'broken' })).toBe(false);
  }
  expect(registry.refusals().map(item => item.code)).toEqual([
    'invalid_id', 'invalid_provider', 'invalid_provider', 'invalid_provider', 'invalid_provider', 'invalid_provider',
  ]);
  registry.register({ definition });
  expect(registry.list().map(item => item.id)).toEqual(['valid']);
  expect(load).not.toHaveBeenCalled();
});

test('reports the first malformed optional field in validation order', () => {
  const bad = { supports: false, isAvailable: false, dispose: false, remote: 'false', paid: 'false' };
  const definition = { ...spec, ...bad };
  const validate = () => defineProviderEntry(definition as unknown as typeof spec);
  for (const field of ['supports', 'isAvailable', 'dispose', 'remote', 'paid'] as const) {
    expect(validate).toThrow(expect.objectContaining({
      code: 'invalid_provider', message: `Invalid provider entry ${field}.`,
    }));
    Reflect.deleteProperty(definition, field);
  }
});
