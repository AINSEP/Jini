import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pinnedFetch } from '../connection-guard.js';
import { testProviderConnection } from '../connection-test.js';
import { listProviderModels } from '../model-catalog.js';

// The real transport, wrapped so a test can observe it or answer in its place.
vi.mock('../connection-guard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../connection-guard.js')>();
  return { ...actual, pinnedFetch: vi.fn(actual.pinnedFetch) };
});

const dnsLookup = async () => [{ address: '8.8.8.8', family: 4 }];
const probe = { protocol: 'openai' as const, baseUrl: 'https://provider.example/v1', apiKey: 'sk-test', model: 'm' };
const catalog = { protocol: probe.protocol, baseUrl: probe.baseUrl, apiKey: probe.apiKey };
const answer = () => ({
  ok: true,
  status: 200,
  body: null,
  text: async () => JSON.stringify({ choices: [{ message: { content: 'ok' } }], data: [{ id: 'gpt-4o' }] }),
});

const servers: Server[] = [];
async function serve(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

describe('provider request transport', () => {
  afterEach(() => {
    vi.mocked(pinnedFetch).mockClear();
    vi.unstubAllGlobals();
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
    }
  });

  it('dials the validated address by default', async () => {
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);
    vi.mocked(pinnedFetch).mockResolvedValueOnce(answer()).mockResolvedValueOnce(answer());

    expect(await testProviderConnection(probe, { dnsLookup })).toMatchObject({ ok: true });
    expect(await listProviderModels(catalog, { dnsLookup })).toMatchObject({ ok: true });

    for (const [request] of vi.mocked(pinnedFetch).mock.calls) {
      expect(request.pinnedAddress).toEqual({ address: '8.8.8.8', family: 4 });
      expect(request.init.redirect).toBe('error');
    }
    expect(pinnedFetch).toHaveBeenCalledTimes(2);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it('keeps a host fetchFn or dispatcher', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(await answer().text()));
    const globalFetch = vi.fn<typeof fetch>(async () => new Response(await answer().text()));
    vi.stubGlobal('fetch', globalFetch);
    const requestInit = { dispatcher: {} as never };

    await testProviderConnection(probe, { dnsLookup, fetchFn });
    await testProviderConnection(probe, { dnsLookup, requestInit });
    await listProviderModels(catalog, { dnsLookup, requestInit });

    expect(fetchFn.mock.calls[0]![1]).toMatchObject({ redirect: 'error' });
    expect(globalFetch).toHaveBeenCalledTimes(2);
    expect(globalFetch.mock.calls[0]![1]).toMatchObject({ dispatcher: requestInit.dispatcher, redirect: 'error' });
    expect(pinnedFetch).not.toHaveBeenCalled();
  });

  it('refuses a redirect', async () => {
    const baseUrl = await serve((_request, response) => response.writeHead(302, { location: '/elsewhere' }).end());

    const result = await testProviderConnection({ ...probe, baseUrl });

    expect(result).toMatchObject({ ok: false, kind: 'unknown' });
    expect(result.detail).toContain('refused to follow a 302 redirect');
  });

  it('reports a deadline or caller abort as a timeout', async () => {
    const baseUrl = await serve(() => {});
    expect(await testProviderConnection({ ...probe, baseUrl }, { timeoutMs: 20 })).toMatchObject({ kind: 'timeout' });

    const controller = new AbortController();
    const stalled = await serve((_request, response) => {
      response.writeHead(200);
      response.write('{');
      setTimeout(() => controller.abort(), 20);
    });
    expect(await listProviderModels({ ...catalog, baseUrl: stalled }, { signal: controller.signal }))
      .toMatchObject({ kind: 'timeout' });
  });

  it('classifies a socket error code as it does for fetch', async () => {
    vi.mocked(pinnedFetch).mockRejectedValueOnce(Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' }));

    expect(await testProviderConnection(probe, { dnsLookup }))
      .toMatchObject({ kind: 'invalid_base_url', detail: 'connect refused' });
  });
});
