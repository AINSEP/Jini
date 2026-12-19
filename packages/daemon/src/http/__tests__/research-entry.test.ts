import { describe, expect, test, vi } from 'vitest';
import { createWebSearchRegistry, type WebSearchResult } from '@jini-ai/core/contracts/web-search';
import { assertSharedRender, runProviderEntryConformance } from '@jini-ai/core/provider-entry/testkit';
import { createResearchSearchRoute } from '../research.js';
import { createResearchProviderEntry } from '../research-entry.js';
import { createTavilyWebSearchEntry } from '../research-tavily.adapter.js';
import { createRouteTestErrors } from './fakes/route-host.js';

const baseUrlGuard = { validate: () => ({}) };
const credentials = { apiKey: 'fixture-secret' };
const request = { query: 'forecast' };
const source = { title: 'Forecast', url: 'https://example.test', snippet: 'Cloudy', provider: 'tavily' };
const output = { answer: 'Rain', sources: [source] };
function tavily(fetch: typeof globalThis.fetch = async () => Response.json({
  answer: output.answer, results: [{ title: source.title, url: source.url, content: source.snippet }],
})) {
  return createTavilyWebSearchEntry({ baseUrlGuard, credentials }, { fetch });
}
const host = () => createResearchProviderEntry({ transport: { id: 'host', search: async () => output }, credentials });

describe('Tavily web search', () => {
  runProviderEntryConformance(test, { makeEntry: () => tavily(), sampleRequest: () => request });
});
describe('host web search', () => {
  runProviderEntryConformance(test, { makeEntry: host, sampleRequest: () => request });
});

test('Tavily returns versioned shared data, never exposes a secret or a transport exception', async () => {
  const { provider } = tavily();
  expect(provider.credentialKeys).toEqual(['TAVILY_API_KEY']);
  expect(JSON.stringify(provider)).not.toContain(credentials.apiKey);
  const port = await provider.load({});
  expect(await port.search(request, {})).toEqual({ status: 'ok', value: { schemaVersion: 1, ...output } });
  const broken = await tavily(async () => { throw new Error(credentials.apiKey); }).provider.load({});
  expect(await broken.search(request, {})).toEqual({
    status: 'unknown', error: { code: 'unexpected_response', message: 'The search request failed.' },
  });
});

test('refuses missing credentials and unsupported queries without dispatch, even on direct port calls', async () => {
  const search = vi.fn(async () => output);
  const transport = { id: 'host', search };
  const empty = await createResearchProviderEntry({ transport, credentials: {} }).provider.load({});
  expect(await empty.search(request, {})).toMatchObject({ status: 'rejected', error: { code: 'not_configured', message: 'Missing credentials for host: apiKey.' } });
  const ready = await createResearchProviderEntry({ transport, credentials }).provider.load({});
  expect(await ready.search({ query: ' ' }, {})).toMatchObject({ status: 'rejected', error: { code: 'unsupported' } });
  expect(await ready.search({ ...request, maxSources: -1 }, {})).toMatchObject({ status: 'rejected', error: { code: 'unsupported' } });
  expect(await ready.search(request, { signal: AbortSignal.abort() })).toMatchObject({ status: 'rejected', error: { code: 'invalid_request' } });
  expect(search).not.toHaveBeenCalled();
});

test('HTTP registry selection honors a workspace pin, explicit overrides and credential refusals', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const registry = createWebSearchRegistry({ providers: [tavily(fetch), host()] }, { defaultProviderId: 'tavily' });
  const route = createResearchSearchRoute({ webSearch: { registry, settingId: 'host', credentialsPresent: new Set(['apiKey']) } });
  const deps = { baseUrlGuard, reportInternalError: createRouteTestErrors().reportInternalError };
  expect(await route.handle({ input: request, deps })).toMatchObject({ ok: true, value: { provider: 'host', summary: 'Rain' } });
  const parsed = route.parse({ body: { ...request, providers: ['tavily'] }, params: {}, query: {} });
  if (!parsed.ok) throw new Error('Expected a valid explicit choice');
  expect(await route.handle({ input: parsed.value, deps })).toEqual({ ok: false, error: {
    code: 'NOT_CONFIGURED', message: 'Missing credentials for tavily: TAVILY_API_KEY.',
  } });
  expect(fetch).not.toHaveBeenCalled();
});

test('the HTTP adapter renders shared fields alone after an unusable registry default', async () => {
  const model: WebSearchResult = { schemaVersion: 1, ...output, native: { host: { hidden: true } } };
  await assertSharedRender(model, async shared => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const transport = { id: 'host', search: vi.fn(async () => shared) };
    const entry = createResearchProviderEntry({ transport, credentials });
    const registry = createWebSearchRegistry({ providers: [tavily(fetch), entry] }, { defaultProviderId: 'tavily' });
    const route = createResearchSearchRoute({ webSearch: {
      registry, credentialsPresent: (key, id) => id === 'host' && key === 'apiKey', allowAutoRemote: true,
    } });
    const deps = { baseUrlGuard, reportInternalError: createRouteTestErrors().reportInternalError };
    const result = await route.handle({ input: request, deps });
    expect(fetch).not.toHaveBeenCalled();
    expect(transport.search).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true, value: {
      query: 'forecast', provider: 'host', depth: 'shallow', summary: 'Rain', sources: [source], fetchedAt: expect.any(Number),
    } });
    return !('native' in shared);
  });
});
