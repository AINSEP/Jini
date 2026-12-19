import { expect, test, vi } from 'vitest';
import { defineProviderEntry } from '../provider-entry.js';
import { providerOk } from '../provider-registry.js';
import {
  createWebSearchRegistry, selectWebSearchProvider, webSearchContract, webSearchPort,
  type WebSearchEntry, type WebSearchPort,
} from '../contracts/web-search.js';

const request = { query: 'weather' };
function fixture(id: string, options: Partial<Pick<WebSearchEntry, 'credentialKeys' | 'supports' | 'remote' | 'paid'>> = {}) {
  const load = vi.fn(async (): Promise<WebSearchPort> => ({
    search: async () => providerOk({ value: { schemaVersion: 1, answer: id, sources: [] } }),
  }));
  return { id, provider: defineProviderEntry<WebSearchPort, 'search'>({
    contract: webSearchContract, port: webSearchPort, version: 1, credentialKeys: [], capabilities: ['search'],
    supports: input => input === request, load, ...options,
  }), load };
}

test('web search selects without loading and treats explicit and workspace choices as binding', async () => {
  const providers = ['first', 'preferred', 'workspace', 'chosen'].map(id => fixture(id));
  const registry = createWebSearchRegistry({ providers }, { defaultProviderId: 'preferred' });
  for (const [options, id] of [
    [{ explicitId: 'chosen', settingId: 'workspace' }, 'chosen'], [{ settingId: 'workspace' }, 'workspace'], [{}, 'preferred'],
  ] as const) {
    expect(await selectWebSearchProvider({ registry, request }, options)).toEqual(providerOk({ value: registry.get({ id }) }));
  }
  for (const entry of providers) expect(entry.load).not.toHaveBeenCalled();
});

test('a failed default skips unconfigured vendors and unsupported requests, pins report the precise refusal', async () => {
  const providers = [
    fixture('paid', { paid: true, credentialKeys: ['A'] }), fixture('remote', { remote: true, credentialKeys: ['B'] }),
    fixture('limited', { supports: () => false }), fixture('local'), fixture('last'),
    fixture('default', { credentialKeys: ['TOKEN', 'ACCOUNT', 'REGION'] }),
  ];
  const registry = createWebSearchRegistry({ providers }, { defaultProviderId: 'default' });
  const options = { credentialsPresent: new Set(['ACCOUNT']), allowAutoRemote: true };
  expect(await selectWebSearchProvider({ registry, request }, options)).toMatchObject({ status: 'ok', value: { id: 'local' } });
  for (const key of ['explicitId', 'settingId']) {
    const select = (id: string) => selectWebSearchProvider({ registry, request }, { ...options, [key]: id });
    expect(await select('default')).toEqual({ status: 'rejected', error: {
      code: 'not_configured', message: 'Missing credentials for default: TOKEN, REGION.',
    } });
    for (const id of ['limited', 'absent']) {
      expect(await select(id)).toMatchObject({ status: 'rejected', error: { code: 'unsupported' } });
    }
  }
  for (const entry of providers) expect(entry.load).not.toHaveBeenCalled();
});

test('rejects a foreign descriptor and checks search on first load', async () => {
  const entry = fixture('bad');
  const provider = { ...entry.provider, port: { kind: 'operation', methods: ['other'] } as const };
  expect(() => createWebSearchRegistry({ providers: [{ id: 'bad', provider }] })).toThrow(/port mismatch/);
  entry.load.mockResolvedValueOnce({} as WebSearchPort);
  await expect(entry.provider.load({})).rejects.toThrow('Missing provider method search');
});
