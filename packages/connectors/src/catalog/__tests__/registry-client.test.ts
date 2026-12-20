import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorError } from '../../core/errors.js';
import type { ListingCache } from '../../ports/index.js';
import { createRegistryClient } from '../registry-client.js';

const BASE_URL = 'https://registry.test';
const CLOCK = { nowMs: () => Date.parse('2030-01-01T00:00:00.000Z') };

type Mode = { kind: 'ok'; body: unknown } | { kind: 'throw'; error: Error } | { kind: 'status'; status: number };

function fakeFetch(initial: Mode) {
  let mode = initial;
  const urls: string[] = [];
  const fetch = async ({ url }: { url: string }) => {
    urls.push(url);
    if (mode.kind === 'throw') throw mode.error;
    if (mode.kind === 'status') return { ok: false, status: mode.status, body: null, json: async () => ({}) };
    // Captured before the closure: `mode` is reassignable, so its narrowing does not
    // survive into the deferred `json` callback.
    const body = mode.body;
    return { ok: true, status: 200, body: new Response(JSON.stringify(body)).body, json: async () => body };
  };
  return { fetch, urls, setMode: (next: Mode) => { mode = next; } };
}

function memoryCache() {
  const rows = new Map<string, { value: string; expiresAtMs: number }>();
  const sets: { key: string; expiresAtMs: number }[] = [];
  const cache: ListingCache = {
    get: ({ key, nowMs }) => {
      const row = rows.get(key);
      return row !== undefined && row.expiresAtMs > nowMs ? row.value : undefined;
    },
    set: ({ key, value, expiresAtMs }) => {
      rows.set(key, { value, expiresAtMs });
      sets.push({ key, expiresAtMs });
    },
  };
  return { cache, rows, sets };
}

const VALID_BODY = {
  servers: [
    {
      server: {
        name: 'com.acme/docs',
        description: 'Docs search',
        version: '1.0.0',
        remotes: [{ type: 'streamable-http', url: 'https://mcp.example/sse' }],
      },
    },
  ],
  metadata: { nextCursor: 'next-page', count: 1 },
};

function client(fetch: ReturnType<typeof fakeFetch>['fetch'], cache?: ListingCache, extra: { verifiedNamespaces?: readonly string[]; untrustedNamespaces?: readonly string[] } = {}) {
  return createRegistryClient({ fetch, baseUrl: BASE_URL, clock: CLOCK, ...(cache === undefined ? {} : { cache }), ...extra });
}

describe('createRegistryClient requests', () => {
  it('requests the documented URL with only the supplied parameters', async () => {
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    await client(fake.fetch).list({ search: 'docs', cursor: 'c1', limit: 5 });
    expect(fake.urls).toEqual([`${BASE_URL}/v0/servers?version=latest&search=docs&limit=5&cursor=c1`]);
  });

  it('always asks for the latest version and omits empty inputs', async () => {
    const fake = fakeFetch({ kind: 'ok', body: { servers: [] } });
    await client(fake.fetch).list({ search: '', cursor: '' });
    expect(fake.urls).toEqual([`${BASE_URL}/v0/servers?version=latest`]);
  });
});

describe('createRegistryClient pages', () => {
  it('normalizes valid rows, counts invalid ones and keeps the next cursor', async () => {
    const fake = fakeFetch({
      kind: 'ok',
      body: {
        servers: [
          VALID_BODY.servers[0],
          { server: { name: 'missing-version' } },
          'not a row',
        ],
        metadata: { nextCursor: 'next-page' },
      },
    });
    const page = await client(fake.fetch).list();
    expect(page.listings.map((item) => item.id)).toEqual(['com.acme/docs']);
    expect(page.dropped).toBe(2);
    expect(page.nextCursor).toBe('next-page');
    expect(page.stale).toBe(false);
  });

  it('returns a null cursor when the registry omits metadata', async () => {
    const fake = fakeFetch({ kind: 'ok', body: { servers: [] } });
    expect((await client(fake.fetch).list()).nextCursor).toBeNull();
  });

  it('rechecks verification on cached listings under the current host policy', async () => {
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    const { cache } = memoryCache();
    const page = await client(fake.fetch, cache, { verifiedNamespaces: ['com.acme'] }).list();
    expect(page.listings[0]?.verifiedPublisher).toBe(true);
    fake.setMode({ kind: 'status', status: 503 });
    const stale = await client(fake.fetch, cache).list();
    expect(stale.stale).toBe(true);
    expect(stale.listings[0]?.verifiedPublisher).toBe(false);
  });

  it('applies the host untrusted namespaces', async () => {
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    const page = await client(fake.fetch, undefined, { verifiedNamespaces: ['com.acme'], untrustedNamespaces: ['com.acme'] }).list();
    expect(page.listings[0]?.verifiedPublisher).toBe(false);
  });

  it('caches a successful page with the clock-based expiry', async () => {
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    const memory = memoryCache();
    await client(fake.fetch, memory.cache).list();
    expect(memory.sets).toHaveLength(1);
    expect(memory.sets[0]?.expiresAtMs).toBe(CLOCK.nowMs() + 5 * 60 * 1000);
  });
});

describe('createRegistryClient failures', () => {
  it('serves the cached page stale when the transport fails', async () => {
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    const memory = memoryCache();
    const registry = client(fake.fetch, memory.cache);
    const fresh = await registry.list();
    fake.setMode({ kind: 'throw', error: new Error('offline') });
    const stale = await registry.list();
    expect(stale.stale).toBe(true);
    expect(stale.listings).toEqual(fresh.listings);
    expect(stale.nextCursor).toBe('next-page');
  });

  it('serves the cache stale on a non-ok response', async () => {
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    const memory = memoryCache();
    const registry = client(fake.fetch, memory.cache);
    await registry.list();
    fake.setMode({ kind: 'status', status: 503 });
    expect((await registry.list()).stale).toBe(true);
  });

  it('serves the cache stale when the envelope is malformed', async () => {
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    const memory = memoryCache();
    const registry = client(fake.fetch, memory.cache);
    await registry.list();
    fake.setMode({ kind: 'ok', body: { servers: 'not-an-array' } });
    expect((await registry.list()).stale).toBe(true);
  });

  it('throws a typed registry error naming the URL when nothing is cached', async () => {
    const fake = fakeFetch({ kind: 'throw', error: new Error('offline') });
    const error = await client(fake.fetch).list().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConnectorError);
    expect((error as ConnectorError).code).toBe('CONNECTOR_REGISTRY_UNAVAILABLE');
    expect((error as ConnectorError).message).toContain(BASE_URL);
    expect((error as ConnectorError).message).toContain('the request or response read failed');
  });

  it('throws when the cached value is unreadable', async () => {
    const fake = fakeFetch({ kind: 'throw', error: new Error('offline') });
    const cache = { get: () => 'not json', set: vi.fn() };
    await expect(client(fake.fetch, cache).list()).rejects.toBeInstanceOf(ConnectorError);
  });

  it('throws when a cached value is JSON but not a page', async () => {
    const fake = fakeFetch({ kind: 'throw', error: new Error('offline') });
    const cache = { get: () => JSON.stringify({ listings: 'nope' }), set: vi.fn() };
    await expect(client(fake.fetch, cache).list()).rejects.toBeInstanceOf(ConnectorError);
  });
});

describe('createRegistryClient defaults', () => {
  afterEach(() => vi.useRealTimers());

  it('uses Date.now when no clock is supplied', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-05-05T00:00:00.000Z'));
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    const memory = memoryCache();
    await createRegistryClient({ fetch: fake.fetch, baseUrl: BASE_URL, cache: memory.cache }).list();
    expect(memory.sets[0]?.expiresAtMs).toBe(Date.parse('2030-05-05T00:00:00.000Z') + 5 * 60 * 1000);
  });

  it('defaults to the public MCP registry', async () => {
    const fake = fakeFetch({ kind: 'ok', body: { servers: [] } });
    await createRegistryClient({ fetch: fake.fetch }).list();
    expect(fake.urls[0]?.startsWith('https://registry.modelcontextprotocol.io/v0/servers')).toBe(true);
  });
});

describe('registry budgets and cache isolation', () => {
  afterEach(() => vi.useRealTimers());

  it('stops reading at the byte budget and cancels the response stream', async () => {
    const cancel = vi.fn();
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      controller.enqueue(new Uint8Array(4));
      if (pull.mock.calls.length === 4) controller.close();
    });
    const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    const registry = createRegistryClient({ fetch: async () => new Response(body), maxResponseBytes: 8 });
    await expect(registry.list()).rejects.toMatchObject({ code: 'CONNECTOR_REGISTRY_TOO_LARGE' });
    expect(pull).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('times out while reading and aborts the transport', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    let transportSignal: AbortSignal | undefined;
    const registry = createRegistryClient({
      timeoutMs: 20,
      fetch: async ({ signal }) => {
        transportSignal = signal;
        return new Response(new ReadableStream({ cancel }));
      },
    });
    const assertion = expect(registry.list()).rejects.toMatchObject({ code: 'CONNECTOR_REGISTRY_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(20);
    await assertion;
    expect(transportSignal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rejects a page beyond the row limit', async () => {
    const fake = fakeFetch({ kind: 'ok', body: { servers: Array(1001).fill(VALID_BODY.servers[0]) } });
    await expect(client(fake.fetch).list()).rejects.toMatchObject({ code: 'CONNECTOR_REGISTRY_TOO_LARGE' });
  });

  it('accepts large consecutive pages with independent budgets', async () => {
    const servers = Array.from({ length: 1000 }, (_, i) => ({ server: { name: `com.acme/item-${i}`, version: '1' } }));
    const fake = fakeFetch({ kind: 'ok', body: { servers, metadata: { nextCursor: 'second' } } });
    const registry = client(fake.fetch);
    const first = await registry.list();
    fake.setMode({ kind: 'ok', body: { servers: [{ server: { name: 'com.acme/last', version: '1' } }] } });
    const second = await registry.list({ cursor: first.nextCursor! });
    expect(first.listings).toHaveLength(1000);
    expect(second.listings.map((row) => row.id)).toEqual(['com.acme/last']);
    expect(second.nextCursor).toBeNull();
    expect(fake.urls[1]).toContain('cursor=second');
  });

  it('keeps search and cursor fields distinct in the cache key', async () => {
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    const memory = memoryCache();
    const registry = client(fake.fetch, memory.cache);
    await registry.list({ search: 'a:b', cursor: 'c' });
    fake.setMode({ kind: 'status', status: 503 });
    await expect(registry.list({ search: 'a', cursor: 'b:c' })).rejects.toMatchObject({ code: 'CONNECTOR_REGISTRY_UNAVAILABLE' });
    expect((await registry.list({ search: 'a:b', cursor: 'c' })).stale).toBe(true);
  });

  it('treats a cached page with an invalid listing as a miss', async () => {
    const report = vi.fn();
    const fake = fakeFetch({ kind: 'status', status: 503 });
    const registry = createRegistryClient({
      fetch: fake.fetch,
      cache: { get: () => JSON.stringify({ listings: [null], dropped: 0, nextCursor: null }), set: vi.fn() },
      onCacheError: report,
    });
    await expect(registry.list()).rejects.toMatchObject({ code: 'CONNECTOR_REGISTRY_UNAVAILABLE' });
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONNECTOR_CACHE_INVALID' }));
  });

  it('reports rejecting cache ports without overriding the registry outcome', async () => {
    const report = vi.fn();
    const fake = fakeFetch({ kind: 'ok', body: VALID_BODY });
    const registry = createRegistryClient({
      fetch: fake.fetch,
      cache: { get: vi.fn().mockRejectedValue(new Error('read')), set: vi.fn().mockRejectedValue(new Error('write')) },
      onCacheError: report,
    });
    expect((await registry.list()).listings.map((row) => row.id)).toEqual(['com.acme/docs']);
    fake.setMode({ kind: 'status', status: 503 });
    await expect(registry.list()).rejects.toThrow('HTTP 503');
    expect(report.mock.calls.map(([diagnostic]) => diagnostic.code)).toEqual(['CONNECTOR_CACHE_WRITE_FAILED', 'CONNECTOR_CACHE_READ_FAILED']);
  });
});

it('retains transport exceptions only in host diagnostics', async () => {
  const cause = new Error('fixture-secret');
  const onDiagnostic = vi.fn();
  const deps = { fetch: fakeFetch({ kind: 'throw', error: cause }).fetch, onDiagnostic };
  const error = await createRegistryClient(deps).list().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ConnectorError);
  expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('fixture-secret');
  expect(onDiagnostic).toHaveBeenCalledWith({ code: 'CONNECTOR_REGISTRY_UNAVAILABLE', cause });
});

it('drops registry rows with disallowed endpoints', async () => {
  const body = {
    servers: [
      { server: { name: 'com.acme/insecure', version: '1', remotes: [{ type: 'streamable-http', url: 'http://localhost/mcp' }] } },
      ...VALID_BODY.servers,
    ],
  };
  const page = await client(fakeFetch({ kind: 'ok', body }).fetch).list();
  expect(page.dropped).toBe(1);
  expect(page.listings.map(({ id }) => id)).not.toContain('com.acme/insecure');
});
