import { createBuiltinVendorAdapterRegistry } from '../vendor-registry.js';
import { createNodeMediaHttpClient, nodeMediaGuardedFetch } from '../node.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHttpClient } from '@jini-ai/platform/http/guarded';
import type { HttpClientPort } from '@jini-ai/core/primitives';
import { buildRenderContext } from '../context.js';
import { createMediaDispatchEngine } from '../engine.js';
import { bytesFromOpenAICompatibleData } from '../openai-compatible.js';
import { fetchMediaOutbound } from '../outbound.js';
import { assertAndFetchExternalAsset } from '../ssrf-guard.js';
import { dispatchVendorRequest } from '../vendor-adapter.js';
import type { RenderContext } from '../types.js';
import { testNodeGuardedHttpPorts, testPinnedRequests } from './outbound-fixtures.js';

vi.mock('@jini-ai/platform/http/guarded', async (importOriginal) => {
  const original = await importOriginal<typeof import('@jini-ai/platform/http/guarded')>();
  const { testNodeGuardedHttpPorts } = await import('./outbound-fixtures.js');
  return { ...original, createNodeGuardedHttpPorts: testNodeGuardedHttpPorts };
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function context(httpClient: HttpClientPort = createNodeMediaHttpClient({})): RenderContext {
  return { ...buildRenderContext({ request: { surface: 'image', model: 'dall-e-3' },
    resolvedAudioKind: undefined, length: undefined, duration: undefined }),
    guardedFetch: nodeMediaGuardedFetch, ...(httpClient === undefined ? {} : { httpClient }) };
}

type Path = { name: string; invoke(url: string, ctx: RenderContext): Promise<Buffer>; generationCalls: number };
const paths: Path[] = [
  { name: 'OpenAI asset', generationCalls: 1, invoke: async (_url, ctx) =>
    (await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'openai', routeKey: 'image' })!, ctx, credentials: { apiKey: 'test' } })).bytes },
  { name: 'OpenRouter asset', generationCalls: 1, invoke: async (_url, ctx) =>
    (await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'openrouter', routeKey: 'image' })!, ctx, credentials: { apiKey: 'test' } })).bytes },
  { name: 'shared OpenAI-compatible asset', generationCalls: 0, invoke: (url, ctx) =>
    bytesFromOpenAICompatibleData({ data: { data: [{ url }] }, providerTag: 'fixture' }, ctx) },
  { name: 'vendor request', generationCalls: 0, invoke: async (url, ctx) =>
    (await dispatchVendorRequest({ ctx, credentials: {}, adapter: {
      buildRequest: () => ({ url, init: { method: 'POST' }, meta: undefined }),
      parseResponse: async ({ resp }) => ({ bytes: Buffer.from(await resp.arrayBuffer()), providerNote: 'fixture' }),
    } })).bytes },
  { name: 'existing strict asset helper', generationCalls: 0, invoke: async (url, ctx) =>
    Buffer.from(await (await assertAndFetchExternalAsset({ url }, ctx)).arrayBuffer()) },
];

function wire(url: string, redirect = false) {
  const fetchMock = vi.fn(async (requestUrl: string) => {
    if (requestUrl.includes('/images/generations')) return new Response(JSON.stringify({ data: [{ url }] }));
    if (requestUrl.includes('/chat/completions')) return new Response(JSON.stringify({ choices: [
      { message: { images: [{ image_url: { url } }] } },
    ] }));
    if (redirect) return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } });
    return new Response(Buffer.from([0xff, 0x00, 0x80, 0x42]));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

for (const path of paths) describe(path.name, () => {
  // REGRESSION: fails if this path's fetchMediaOutbound/assertAndFetchExternalAsset call is replaced with raw fetchWithTimeout.
  it.each(['http://10.0.0.1/secret', 'http://127.0.0.1/secret', 'http://169.254.169.254/secret', 'http://[::ffff:7f00:1]/secret'])('refuses %s with the explicit Node guard', async (url) => {
    const raw = wire(url);
    await expect(path.invoke(url, context())).rejects.toThrow(/blocked|rejected/);
    expect(raw).toHaveBeenCalledTimes(path.generationCalls);
  });
  // REGRESSION: fails if this path omits redirect:error when forwarding to the guarded client.
  it('refuses a public redirect to loopback before a second connection', async () => {
    const url = 'https://cdn.example/asset';
    const raw = wire(url, true);
    await expect(path.invoke(url, context())).rejects.toThrow(/redirect/);
    expect(raw).toHaveBeenCalledTimes(path.generationCalls + 1);
    expect(raw.mock.calls.some(([target]) => target.includes('127.0.0.1'))).toBe(false);
  });
  // REGRESSION: fails if this path ignores its injected guarded HttpClientPort and uses raw fetchWithTimeout.
  it('allows public binary bytes through the injected guard', async () => {
    const url = 'https://cdn.example/asset';
    wire(url);
    const ports = testNodeGuardedHttpPorts();
    const transport = vi.fn(ports.transport.requestPinned);
    const client = createHttpClient({ ...ports, transport: { requestPinned: transport }, userAgent: 'fixture', policy: {
      allowedSchemes: ['https', 'http'], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 5,
      connectTimeoutMs: 600_000, maxResponseBytes: 1024, maxDecompressedBytes: 1024,
    } });
    expect(await path.invoke(url, context(client))).toEqual(Buffer.from([0xff, 0x00, 0x80, 0x42]));
    expect(transport).toHaveBeenCalledTimes(path.generationCalls + 1);
    expect(transport.mock.calls.at(-1)?.[0].peer.ip).toBe('93.184.216.34');
  });
});

describe('DNS, development and timeout policy', () => {
  // REGRESSION: fails if fetchMediaOutbound removes the init.dispatcher rejection.
  it('refuses a raw dispatcher override before contacting the transport', async () => {
    const raw = wire('https://cdn.example/a');
    const init: RequestInit = {};
    Object.defineProperty(init, 'dispatcher', { value: {}, enumerable: true });
    await expect(fetchMediaOutbound({ url: 'https://cdn.example/a', timeoutMs: 1000, httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch }, { init }))
      .rejects.toThrow(/guarded HTTP client/);
    expect(raw).not.toHaveBeenCalled();
  });
  // REGRESSION: fails if fetchMediaOutbound accepts an unsupported body/method.
  it('refuses transport overrides and unsupported wire requests before I/O', async () => {
    const raw = wire('https://cdn.example/a');
    await expect(fetchMediaOutbound({ url: 'https://cdn.example/a', timeoutMs: 1000, httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch }, { init: { method: 'CONNECT' } })).rejects.toThrow(/method/);
    await expect(fetchMediaOutbound({ url: 'https://cdn.example/a', timeoutMs: 1000, httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch }, { init: { body: new Blob(['binary']), method: 'POST' } })).rejects.toThrow(/body/);
    expect(raw).not.toHaveBeenCalled();
  });
  // REGRESSION: fails if fetchMediaOutbound returns a truncated guarded response as successful media bytes.
  it('refuses clipped bytes instead of returning a corrupt artifact', async () => {
    const client: HttpClientPort = { send: async () => ({ status: 200, headers: {},
      bodyText: 'partial', bodyBytes: new Uint8Array([0xff]), bodyBytesTruncated: true }) };
    await expect(fetchMediaOutbound({ guardedFetch: nodeMediaGuardedFetch, url: 'https://cdn.example/a', timeoutMs: 1000, httpClient: client })).rejects.toThrow(/truncated/);
  });
  // REGRESSION: fails if fetchMediaOutbound omits its default maxResponseBytes policy or totalDeadlineMs.
  it('bounds default media buffering and preserves caller cancellation', async () => {
    testPinnedRequests.length = 0;
    wire('https://cdn.example/a');
    const abort = new AbortController();
    await fetchMediaOutbound({ url: 'https://cdn.example/a', timeoutMs: 1000, httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch }, { init: { signal: abort.signal } });
    expect(testPinnedRequests[0]?.maxResponseBytes).toBe(96 * 1024 * 1024);
    expect(testPinnedRequests[0]?.totalDeadlineMs).toBe(1000);
    abort.abort(new Error('caller stopped'));
    await expect(fetchMediaOutbound({ url: 'https://cdn.example/a', timeoutMs: 1000, httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch }, { init: { signal: abort.signal } })).rejects.toThrow('caller stopped');
    expect(testPinnedRequests).toHaveLength(1);
  });
  // Exercise the client that resolves and pins the actual connection, including failing DNS.
  it('fails closed on loopback, mixed answers, empty answers and DNS errors', async () => {
    const raw = wire('https://cdn.example/a');
    for (const addresses of [[], ['127.0.0.1'], ['93.184.216.34', '10.0.0.1']]) {
      const httpClient = createNodeMediaHttpClient({}, { dns: { resolve: async () => addresses } });
      await expect(assertAndFetchExternalAsset({ url: 'https://cdn.example/a' }, { httpClient, guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow();
    }
    const httpClient = createNodeMediaHttpClient({}, { dns: { resolve: async () => { throw new Error('DNS unavailable'); } } });
    await expect(assertAndFetchExternalAsset({ url: 'https://cdn.example/a' }, { httpClient, guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow('DNS unavailable');
    expect(raw).not.toHaveBeenCalled();
  });
  // REGRESSION: fails if assertAndFetchExternalAsset restores its precheck followed by unpinned fetchWithTimeout.
  it('refuses a provider asset DNS name resolving to private or mixed peers', async () => {
    const raw = wire('https://cdn.example/a');
    for (const address of ['10.0.0.1', '::1', '169.254.169.254']) {
      await expect(assertAndFetchExternalAsset({ url: 'https://cdn.example/a' }, {
        httpClient: createNodeMediaHttpClient({}, { dns: { resolve: async () => ['93.184.216.34', address] } }),
        guardedFetch: nodeMediaGuardedFetch,
      })).rejects.toThrow(/rejected/);
    }
    expect(raw).not.toHaveBeenCalled();
  });
  // REGRESSION: fails if the explicit Node client ignores allowPrivateNetwork:true or forwards init.redirect.
  it('requires explicit development opt-in and still refuses redirects', async () => {
    const url = 'http://127.0.0.1/asset';
    wire(url);
    await expect(fetchMediaOutbound({ url, timeoutMs: 1000, httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/rejected/);
    expect((await fetchMediaOutbound({ guardedFetch: nodeMediaGuardedFetch, url, timeoutMs: 1000, httpClient: createNodeMediaHttpClient({}, { allowPrivateNetwork: true }) })).status).toBe(200);
    wire(url, true);
    await expect(fetchMediaOutbound({ guardedFetch: nodeMediaGuardedFetch, url, timeoutMs: 1000, httpClient: createNodeMediaHttpClient({}, { allowPrivateNetwork: true }) }, { init: { redirect: 'follow' } })).rejects.toThrow(/redirect/);
  });
  // REGRESSION: fails if the engine drops its required httpClient when constructing RenderContext.
  it('threads the host guard through engine generation and provider asset parsing', async () => {
    wire('https://cdn.example/a');
    const ports = testNodeGuardedHttpPorts();
    const send = vi.fn(createHttpClient({ ...ports, userAgent: 'fixture', policy: {
      allowedSchemes: ['https'], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 0,
      connectTimeoutMs: 600_000, maxResponseBytes: 1024, maxDecompressedBytes: 1024,
    } }).send);
    const engine = createMediaDispatchEngine({ registry: createBuiltinVendorAdapterRegistry(), httpClient: { send }, guardedFetch: nodeMediaGuardedFetch }, { credentials: { openai: { apiKey: 'test' } } });
    const result = await engine.generate({ surface: 'image', model: 'dall-e-3' });
    expect(result.bytes).toEqual(Buffer.from([0xff, 0x00, 0x80, 0x42]));
    expect(send.mock.calls.map(([{ request }]) => request.totalDeadlineMs)).toEqual([600_000, 120_000]);
    expect(send.mock.calls.every(([, options]) => options?.redirect === 'error')).toBe(true);
  });
});
