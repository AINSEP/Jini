import { expect, test, vi } from 'vitest';
import { createProviderIdAliases, defineProviderEntry, selectProvider, type ProviderEntry } from '../provider-entry.js';
import { createProviderRegistry, providerOk, providerRejected, providerUnknown } from '../provider-registry.js';

const ctx = { workspaceId: 'w', mode: 'test' } as const;
const demoPort = { kind: 'operation', methods: ['read'] } as const;
const operations = (id: string) => ({ read: async () => providerOk({ value: id }) });
const entry = (id: string, options: Partial<Omit<ProviderEntry<ReturnType<typeof operations>>, 'port'>> = {}) => ({
  id, provider: defineProviderEntry({
    port: demoPort, contract: 'demo', version: 1, capabilities: ['read'], credentialKeys: [], load: async () => operations(id), ...options,
  }),
});
const registryFor = (seed: ReturnType<typeof entry>[], defaultProviderId = 'default') =>
  createProviderRegistry({ contract: 'demo' }, { seed, defaultProviderId });

test('explicit, setting, registered default and insertion order have descending priority', async () => {
  const registry = registryFor(['first', 'default', 'setting', 'chosen'].map(id => entry(id)));
  for (const [options, id] of [
    [{ explicitId: 'chosen', settingId: 'setting' }, 'chosen'], [{ settingId: 'setting' }, 'setting'], [{}, 'default'],
  ] as const) {
    expect(await selectProvider(registry, options)).toEqual(providerOk({ value: registry.get({ id }) }));
  }
});

test('unknown, blank, unavailable and unsupported pins never select a replacement', async () => {
  const registry = registryFor([
    entry('default'), entry('locked', { credentialKeys: ['token'] }), entry('limited', { supports: () => false }),
    entry('offline', { isAvailable: async () => providerUnknown({ code: 'network', message: 'offline' }) }),
    entry('broken', { supports: () => { throw new Error('private'); } }),
    entry('wrong', { contract: 'other' }),
  ]);
  for (const [id, code] of [
    ['missing', 'not_found'], ['', 'not_found'], ['locked', 'not_configured'], ['limited', 'unsupported'],
    ['offline', 'provider_error'], ['broken', 'provider_error'], ['wrong', 'invalid_request'],
  ] as const) {
    for (const options of [{ explicitId: id, settingId: 'default' }, { settingId: id }]) {
      const result = await selectProvider(registry, { ...options, request: 'read', probe: ctx });
      expect(result).toMatchObject({ status: 'rejected', error: { code } });
      expect(JSON.stringify(result)).not.toContain('private');
    }
  }
});

test('fallback requires every credential and support, probes once and never loads', async () => {
  const load = vi.fn(async () => operations('wrong'));
  const isAvailable = vi.fn(async () => providerRejected({ code: 'unauthorized', message: 'Denied' }));
  const registry = registryFor([
    entry('locked', { credentialKeys: ['a', 'b'] }), entry('limited', { supports: request => request === 'write' }),
    entry('default', { isAvailable }), entry('ready', { credentialKeys: ['a'], load }), entry('later'),
  ]);
  const result = await selectProvider(registry, { credentialsPresent: new Set(['a']), request: 'read', probe: ctx });
  expect(result).toEqual(providerOk({ value: registry.get({ id: 'ready' }) }));
  expect(isAvailable).toHaveBeenCalledExactlyOnceWith(ctx);
  expect(load).not.toHaveBeenCalled();
  expect(await selectProvider(registry, { explicitId: 'locked', credentialsPresent: (key, id) => id === 'locked' && ['a', 'b'].includes(key) }))
    .toEqual(providerOk({ value: registry.get({ id: 'locked' }) }));
});

test('paid and remote fallback require opt-in before any probe, including with credentials', async () => {
  for (const flag of [{ paid: true }, { remote: true }]) {
    const registry = registryFor([entry('vendor', { ...flag, credentialKeys: ['key'] })]);
    const probe = vi.fn(async () => providerOk<true>({ value: true }));
    const options = { credentialsPresent: new Set(['key']), probe };
    expect(await selectProvider(registry, options)).toMatchObject({ status: 'rejected', error: { code: 'not_configured' } });
    expect(probe).not.toHaveBeenCalled();
    for (const choice of [{ allowAutoRemote: true }, { settingId: 'vendor' }, { explicitId: 'vendor' }]) {
      expect(await selectProvider(registry, { ...options, ...choice })).toEqual(providerOk({ value: registry.get({ id: 'vendor' }) }));
    }
    expect(probe).toHaveBeenCalledTimes(3);
  }
});

test('aliases resolve only declared legacy ids at get and selection without changing registration', async () => {
  const registry = registryFor([entry('tavily_search'), entry('default')]);
  const mapping = { 'tavily-search': 'tavily_search' };
  const aliases = createProviderIdAliases(mapping);
  mapping['tavily-search'] = 'default';
  const value = registry.get({ id: 'tavily_search' });
  expect(aliases.get(registry, 'tavily-search')).toBe(value);
  expect(aliases.resolve('other-id')).toBe('other-id');
  expect(aliases.resolve('tavily_search')).toBe('tavily_search');
  expect(registry.get({ id: 'tavily-search' })).toBeUndefined();
  expect(() => registry.register({ definition: entry('tavily-search') })).toThrow(/must match/);
  expect(await selectProvider(registry, { aliases, settingId: 'tavily-search' })).toEqual(providerOk({ value }));
  expect(await selectProvider(registry, { aliases, explicitId: 'tavily-search' })).toEqual(providerOk({ value }));
  expect(() => createProviderIdAliases({ 'old-id': 'new-id' })).toThrow(/valid target/);
  expect(() => createProviderIdAliases({ canonical: 'other' })).toThrow(/hyphenated/);
});

test('absence of request data cannot override a provider veto, and failed probes reject pins', async () => {
  const registry = registryFor([entry('default', { supports: () => false }), entry('local')]);
  expect(await selectProvider(registry)).toEqual(providerOk({ value: registry.get({ id: 'local' }) }));
  expect(await selectProvider(registry, { settingId: 'default' })).toMatchObject({
    status: 'rejected', error: { code: 'unsupported' },
  });
  const refusal = providerRejected({ code: 'unauthorized', message: 'Access denied' });
  expect(await selectProvider(registry, { explicitId: 'local', probe: async () => refusal })).toBe(refusal);
  expect(await selectProvider(registry, { explicitId: 'local', probe: async () => { throw new Error('private'); } }))
    .toEqual(providerRejected({ code: 'provider_error', message: 'Could not check provider local.' }));
});

test('names only absent keys in declaration order for either pin and an exhausted default', async () => {
  const registry = registryFor([entry('default', { credentialKeys: ['token', 'account', 'region'] })]);
  for (const pin of [{ explicitId: 'default' }, { settingId: 'default' }, {}]) {
    for (const credentialsPresent of [new Set(['account']), (key: string) => key === 'account']) {
      expect(await selectProvider(registry, { ...pin, credentialsPresent })).toEqual(providerRejected({
        code: 'not_configured', message: 'Missing credentials for default: token, region.',
      }));
    }
  }
});

test('a veto without any usable alternative stays unsupported', async () => {
  const registry = registryFor([entry('only', { supports: () => false })]);
  expect(await selectProvider(registry)).toEqual(providerRejected({
    code: 'unsupported', message: 'Provider only does not support this request.',
  }));
});

test('even with opt-in, unconfigured vendors never get probed or selected', async () => {
  const probe = vi.fn(async () => providerOk<true>({ value: true }));
  const registry = registryFor([
    entry('paid', { paid: true, credentialKeys: ['token'] }),
    entry('default', { remote: true, credentialKeys: ['token'] }),
    entry('local'), entry('later'),
  ]);
  expect(await selectProvider(registry, { allowAutoRemote: true, probe }))
    .toEqual(providerOk({ value: registry.get({ id: 'local' }) }));
  expect(probe).toHaveBeenCalledExactlyOnceWith(registry.get({ id: 'local' }));
});

test('requires a literal true value from a host availability check', async () => {
  const isAvailable = vi.fn(async () => providerOk<true>({ value: true }))
    .mockResolvedValueOnce(providerOk({ value: false as unknown as true }));
  const registry = registryFor([entry('default', { isAvailable })]);

  expect(await selectProvider(registry, { explicitId: 'default', probe: ctx })).toEqual(providerRejected({
    code: 'provider_error', message: 'Could not confirm availability of default.',
  }));
  expect(await selectProvider(registry, { explicitId: 'default', probe: ctx }))
    .toEqual(providerOk({ value: registry.get({ id: 'default' }) }));
  expect(isAvailable.mock.calls).toEqual([[ctx], [ctx]]);
});

test('keeps the first actionable refusal when the default and fallback both fail', async () => {
  const registry = registryFor([
    entry('first', { credentialKeys: ['token'] }),
    entry('default', { supports: () => false }),
  ]);

  expect(await selectProvider(registry)).toEqual(providerRejected({
    code: 'unsupported', message: 'Provider default does not support this request.',
  }));
});
