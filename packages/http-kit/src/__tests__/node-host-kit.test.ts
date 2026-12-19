import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNodeDispatcher, readBoundedBody, readBoundedBytes, sendBoundedBodyRefusal, sendWebResponse } from '@jini-ai/http-kit/node-bridge';
import { createNodeListener } from '@jini-ai/http-kit/node-listener';
import { markRequestRoute, trackNodeRequest } from '@jini-ai/http-kit/observability';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function start(handler: (incoming: IncomingMessage, out: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function wire({ base, path = '/', method = 'GET', headers, chunks = [], endUpload = true }: {
  base: string; path?: string; method?: string; headers?: string[]; chunks?: string[]; endUpload?: boolean;
}): Promise<{ status: number | undefined; body: string; headers: IncomingMessage['headers'] }> {
  return new Promise((resolve, reject) => {
    const wireHeaders = headers ? ['Host', new URL(base).host, ...headers] : undefined;
    const req = request(base, { path, method, headers: wireHeaders, agent: false }, (res) => {
      res.setEncoding('utf8');
      let body = '';
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
      res.on('error', reject);
    });
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    if (endUpload) req.end();
  });
}

describe('raw byte limits and request policy', () => {
  it('returns 413 for both declared and chunked oversize before a route runs', async () => {
    const dispatcher = createNodeDispatcher();
    const handler = vi.fn(async ({ request }: { request: Request }) => new Response(await request.text()));
    dispatcher.server.route({ method: 'POST', path: '/', handler, maxBodyBytes: 4 });
    const base = await start((incoming, out) => { void dispatcher.handle({ incoming, out }); });
    expect(await wire({ base, method: 'POST', headers: ['Content-Length', '6'], chunks: ['abcdef'] }))
      .toMatchObject({ status: 413, headers: { connection: 'close' } });
    expect(await wire({ base, method: 'POST', chunks: ['ab', 'cde'] })).toMatchObject({ status: 413 });
    expect(handler).not.toHaveBeenCalled();
    expect(await wire({ base, method: 'POST', chunks: ['é', 'é'] })).toMatchObject({ status: 200, body: 'éé' });
  });

  it('flushes a JSON 413 before upload EOF and preserves local bytes at the same cap', async () => {
    const options = { maxBytes: 4, timeoutMs: 2_000 };
    const writes: Uint8Array[] = [];
    const base = await start(async (incoming, out) => {
      if (incoming.url !== '/upload' || incoming.method !== 'POST') {
        out.writeHead(404).end();
        return;
      }
      const result = await readBoundedBytes({ source: { kind: 'http', incoming } }, options);
      if (!result.ok) return sendBoundedBodyRefusal({ res: out, failure: result });
      writes.push(result.bytes);
      out.end();
    });
    const http = await wire({ base, path: '/upload', method: 'POST', chunks: ['ab', 'cde'], endUpload: false });
    expect(http).toMatchObject({ status: 413, headers: { connection: 'close', 'content-type': 'application/json; charset=utf-8' } });
    expect(JSON.parse(http.body)).toEqual({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds the byte limit for this route.' },
    });
    expect(writes).toHaveLength(0);

    const chunks = [Buffer.from([0, 255]), Buffer.from([128, 10])];
    const exact = await readBoundedBytes({ source: { kind: 'local', stream: Readable.from(chunks) } }, options);
    expect(exact).toEqual({ ok: true, bytes: Uint8Array.of(0, 255, 128, 10) });

    const over = Readable.from([...chunks, Buffer.from([0])]);
    const failure = await readBoundedBytes({ source: { kind: 'local', stream: over } }, options);
    if (failure.ok) writes.push(failure.bytes);
    expect(failure).toEqual({ ok: false, reason: 'too-large' });
    expect(over.destroyed).toBe(true);
    expect(writes).toHaveLength(0);
  });

  it.each([
    { headers: ['Content-Encoding', 'gzip'], status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
    { headers: ['Transfer-Encoding', 'chunked'], status: 408, code: 'REQUEST_TIMEOUT' },
  ])('flushes $status without waiting for an unread upload', async ({ headers, status, code }) => {
    const base = await start(async (incoming, out) => {
      const result = await readBoundedBytes({ source: { kind: 'http', incoming } }, { maxBytes: 4, timeoutMs: 100 });
      if (!result.ok) return sendBoundedBodyRefusal({ res: out, failure: result });
      out.writeHead(200).end();
    });
    const reply = await wire({ base, method: 'POST', headers, chunks: ['a'], endUpload: false });
    expect(reply).toMatchObject({ status, headers: { connection: 'close' } });
    expect(JSON.parse(reply.body)).toMatchObject({ error: { code } });
  });

  it('keeps a distinct byte cap on routes sharing one handler, including a parser-rebuilt body', async () => {
    const dispatcher = createNodeDispatcher();
    const handler = async ({ request }: { request: Request }) => new Response(await request.text());
    dispatcher.server.route({ method: 'POST', path: '/tight', handler, maxBodyBytes: 2 });
    dispatcher.server.route({ method: 'POST', path: '/loose', handler, maxBodyBytes: 10 });
    const base = await start((incoming, out) => {
      incoming.resume();
      incoming.once('end', () => { void dispatcher.handle({ incoming, out }, { parsedBody: 'éé' }); });
    });
    expect((await wire({ base, path: '/tight', method: 'POST', chunks: ['a'] })).status).toBe(413);
    expect(await wire({ base, path: '/loose', method: 'POST', chunks: ['b'] })).toMatchObject({ status: 200, body: 'éé' });
  });

  it('reports unsupported, interrupted and exact-limit bodies without destroying a response socket', async () => {
    const reports = vi.fn();
    const started = vi.fn();
    const base = await start((incoming, out) => {
      started();
      void readBoundedBody({ incoming }, { maxBytes: 4, contentTypes: ['application/json'] }).then((result) => {
        reports(result);
        out.end(result.ok ? Buffer.from(result.bytes) : result.reason);
      });
    });
    const allowed = ['Content-Type', 'Application/JSON; charset=utf-8'];
    expect((await wire({ base, method: 'POST', headers: allowed, chunks: ['éé'] })).body).toBe('éé');
    expect((await wire({ base, method: 'POST', headers: allowed, chunks: ['ééé'] })).body).toBe('too-large');
    expect((await wire({ base, method: 'POST', chunks: ['x'] })).body).toBe('unsupported-type');
    const partial = request(base, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '4' } });
    partial.on('error', () => undefined);
    partial.flushHeaders();
    partial.write('x');
    await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(4));
    partial.destroy();
    await vi.waitFor(() => expect(reports).toHaveBeenLastCalledWith({ ok: false, reason: 'interrupted' }));
  });

  it('rejects ambiguous metadata and recognizes the configured method allow-list', async () => {
    const dispatcher = createNodeDispatcher({}, { metadataPolicy: { allowMethod: ['GET'] } });
    const handler = vi.fn(() => new Response('ok'));
    dispatcher.server.route({ method: 'GET', path: '/', handler });
    const base = await start((incoming, out) => { void dispatcher.handle({ incoming, out }); });
    expect((await wire({ base, path: '/?' + 'a'.repeat(4095) })).status).toBe(414);
    expect((await wire({ base, path: '//elsewhere' })).status).toBe(400);
    expect((await wire({ base, path: '/?a=1&%61=2' })).status).toBe(400);
    expect((await wire({ base, headers: ['x-single', 'one', 'X-Single', 'two'] })).status).toBe(400);
    expect(await wire({ base, method: 'POST' })).toMatchObject({ status: 405, headers: { allow: 'GET' } });
    expect(handler).not.toHaveBeenCalled();
    expect((await wire({ base, path: '/?a=1&b=2' })).status).toBe(200);
    expect((await wire({ base, path: '/??a=1&a=2' })).status).toBe(200);
  });

  it('uses path-specific policy methods on every 405, including an empty Allow', async () => {
    const dispatcher = createNodeDispatcher({}, {
      metadataPolicy: { allowMethod: ({ path }) => path === '/read' ? ['GET', 'HEAD'] : [] },
    });
    const handler = vi.fn(() => new Response('ok'));
    dispatcher.server.route({ method: 'POST', path: '/read', handler });
    dispatcher.server.route({ method: 'GET', path: '/read', handler });
    dispatcher.server.route({ method: 'POST', path: '/disabled', handler });
    const base = await start((incoming, out) => { void dispatcher.handle({ incoming, out }); });
    expect(await wire({ base, path: '/read?view=1', method: 'POST' }))
      .toMatchObject({ status: 405, headers: { allow: 'GET, HEAD' } });
    expect(await wire({ base, path: '/disabled', method: 'POST' }))
      .toMatchObject({ status: 405, headers: { allow: '' } });
    expect(handler).not.toHaveBeenCalled();
    expect((await wire({ base, path: '/read' })).status).toBe(200);
  });
});

describe('raw response lifecycle', () => {
  it('adds fallback security headers and closes error responses without overwriting explicit cache policy', async () => {
    const base = await start((_incoming, out) => {
      const response = new Response('unavailable', { status: 503, headers: { 'cache-control': 'private' } });
      void sendWebResponse({ response, res: out }, { defaultHeaders: true, closeOnError: true });
    });
    const response = await fetch(base);
    expect(response.status).toBe(503);
    expect(await response.text()).toBe('unavailable');
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'cache-control': 'private',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      connection: 'close',
    });
  });

  it('cancels a body when the client is gone before the first pull', async () => {
    const pulled = vi.fn();
    const cancel = vi.fn();
    let written: Promise<void> | undefined;
    const started = vi.fn();
    const base = await start((_incoming, out) => {
      started();
      out.once('close', () => {
        const response = new Response(new ReadableStream({ pull: pulled, cancel }, { highWaterMark: 0 }));
        written = sendWebResponse({ response, res: out });
      });
    });
    const req = request(base);
    req.on('error', () => undefined);
    req.end();
    await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
    req.destroy();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    await written;
    expect(pulled).not.toHaveBeenCalled();
  });

  it('cancels an unpulled producer and closes the wire when writing headers fails', async () => {
    const pulled = vi.fn();
    const cancel = vi.fn();
    const failed = vi.fn();
    const base = await start((_incoming, out) => {
      const body = new ReadableStream({ pull: pulled, cancel }, { highWaterMark: 0 });
      void sendWebResponse({ response: new Response(body), res: out }, {
        defaultHeaders: { 'invalid header': 'value' }, closeOnError: true,
      }).catch(failed);
    });
    await expect(wire({ base })).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(failed).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(pulled).not.toHaveBeenCalled();
  });

  it('cancels an unpulled producer while leaving the socket to the caller by default', async () => {
    const pulled = vi.fn();
    const cancel = vi.fn();
    const failed = vi.fn();
    const base = await start((_incoming, out) => {
      const body = new ReadableStream({ pull: pulled, cancel }, { highWaterMark: 0 });
      void sendWebResponse({ response: new Response(body), res: out }, {
        defaultHeaders: { 'invalid header': 'value' },
      }).catch((error: unknown) => {
        failed(error);
        out.statusCode = 502;
        out.end('caller response');
      });
    });
    expect(await wire({ base })).toMatchObject({ status: 502, body: 'caller response' });
    expect(failed).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(pulled).not.toHaveBeenCalled();
  });

  it('tracks matched templates, misses, and disconnects once without recording raw targets', async () => {
    const context = new AsyncLocalStorage<string>();
    const seen = vi.fn();
    const enteredScope = vi.fn();
    const end = vi.fn();
    const trackRequest = vi.fn<ObservabilityPort['trackRequest']>(() => ({
      end,
      run<T>(work: () => T): T {
        enteredScope();
        return context.run('request scope', work);
      },
    }));
    const dispatcher = createNodeDispatcher();
    dispatcher.server.route({ method: 'GET', path: '/row/:id', async handler() {
      await Promise.resolve();
      seen(context.getStore());
      return new Response('ok', { status: 201 });
    } });
    dispatcher.server.route({ method: 'GET', path: '/wait', handler: ({ request }) => new Promise((resolve) => {
      request.signal.addEventListener('abort', () => resolve(new Response('gone')));
    }) });
    const base = await start((incoming, out) => {
      const scope = trackNodeRequest({ incoming, out, observability: { trackRequest } });
      void scope.run(() => dispatcher.handle({ incoming, out }, {
        onRouteMatch: ({ pattern }) => markRequestRoute({ response: out, pattern }),
      }));
    });
    expect((await wire({ base, path: '/row/private?token=secret' })).status).toBe(201);
    expect(seen).toHaveBeenCalledExactlyOnceWith('request scope');
    expect((await wire({ base, path: '/private-miss' })).status).toBe(404);
    const req = request(`${base}/wait`);
    req.on('error', () => undefined);
    req.end();
    await vi.waitFor(() => expect(trackRequest).toHaveBeenCalledTimes(3));
    req.destroy();
    await vi.waitFor(() => expect(end.mock.calls.map(([event]) => event)).toEqual([
      { statusCode: 201, routePattern: '/row/:id' },
      { statusCode: 404, routePattern: 'unmatched' },
      { statusCode: 499, routePattern: '/wait' },
    ]));
    expect(enteredScope).toHaveBeenCalledTimes(3);
    expect(trackRequest.mock.calls.map(([input]) => input)).toEqual(
      Array.from({ length: 3 }, () => ({ method: 'GET', path: 'unmatched' })),
    );
  });
});

describe('node listener', () => {
  it('rejects excess headers and oversized header bytes without hiding duplicates', async () => {
    const dispatcher = createNodeDispatcher({}, { metadataPolicy: {} });
    const handler = vi.fn(() => new Response('ok'));
    dispatcher.server.route({ method: 'GET', path: '/', handler });
    const listener = createNodeListener({
      port: 0, dispatcher, limits: { maxHeadersCount: 4, maxHeaderSize: 512 },
    });
    cleanups.push(listener.stop);
    await listener.start();
    const base = String(listener.origin());
    const headers = ['Connection', 'close', 'X-One', 'one'];
    expect((await wire({ base, headers: [...headers, 'X-Two', 'two'] })).status).toBe(200);
    expect((await wire({ base, headers: [...headers, 'x-one', 'two'] })).status).toBe(400);
    const excess = await wire({ base, headers: [...headers, 'X-Two', 'two', 'x-one', 'three'] });
    expect(excess).toMatchObject({ status: 431, headers: { connection: 'close' } });
    expect(excess.body).toContain('REQUEST_HEADER_FIELDS_TOO_LARGE');
    expect((await wire({ base, headers: [...headers, 'X-Two', 'x'.repeat(1_024)] })).status).toBe(431);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('keeps a disconnected request in flight until its dispatcher settles', async () => {
    let finish!: () => void;
    let signal: AbortSignal | undefined;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const handle = vi.fn(async (
      { incoming, out }: { incoming: IncomingMessage; out: ServerResponse },
      options: { signal: AbortSignal },
    ) => {
      if (incoming.url === '/stalled') {
        signal = options.signal;
        return finished;
      }
      out.end('accepted');
    });
    const listener = createNodeListener({ port: 0, dispatcher: { handle }, limits: { maxInFlight: 1 } });
    cleanups.push(listener.stop);
    await listener.start();
    const base = String(listener.origin());
    const req = request(`${base}/stalled`);
    req.on('error', () => undefined);
    req.end();
    await vi.waitFor(() => expect(signal?.aborted).toBe(false));
    req.destroy();
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    try {
      expect(await wire({ base })).toMatchObject({ status: 503, headers: { 'retry-after': '1' } });
      expect(handle).toHaveBeenCalledOnce();
    } finally {
      finish();
    }
    expect(await wire({ base })).toMatchObject({ status: 200, body: 'accepted' });
  });

  it('binds loopback, returns retryable overload, and aborts the active handler on forced shutdown', async () => {
    let signal: AbortSignal | undefined;
    const handle = vi.fn(async (_required, options) => { signal = options?.signal; });
    const listener = createNodeListener({ port: 0, dispatcher: { handle }, limits: { maxInFlight: 1, shutdownTimeoutMs: 10 } });
    cleanups.push(() => listener.stop());
    await listener.start();
    expect(listener.origin()).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const req = request(String(listener.origin()));
    req.on('error', () => undefined);
    req.end();
    await vi.waitFor(() => expect(handle).toHaveBeenCalledOnce());
    const overloaded = await wire({ base: String(listener.origin()) });
    expect(overloaded).toMatchObject({
      status: 503, headers: { 'retry-after': '1', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' },
    });
    expect(JSON.parse(overloaded.body)).toMatchObject({ error: { retryable: true } });
    expect(signal?.aborted).toBe(false);
    await listener.stop();
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    expect(handle).toHaveBeenCalledOnce();
    expect(listener.origin()).toBeNull();
  });

  it('lets an accepted response drain and keeps its signal live on normal shutdown', async () => {
    const dispatcher = createNodeDispatcher();
    let send!: (response: Response) => void;
    let signal: AbortSignal | undefined;
    dispatcher.server.route({ method: 'GET', path: '/', handler: ({ request }) => new Promise<Response>((resolve) => {
      signal = request.signal;
      send = resolve;
    }) });
    const listener = createNodeListener({ port: 0, dispatcher, limits: { shutdownTimeoutMs: 1500 } });
    const { start, stop, origin } = listener;
    cleanups.push(stop);
    await start();
    const response = fetch(String(origin()));
    await vi.waitFor(() => expect(signal?.aborted).toBe(false));
    const stopped = vi.fn();
    const closed = stop().then(stopped);
    send(new Response('finished'));
    const reply = await response;
    expect(reply.status).toBe(200);
    expect(await reply.text()).toBe('finished');
    await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce(), { timeout: 500 });
    await closed;
    expect(signal?.aborted).toBe(false);
    await start();
    expect(origin()).not.toBeNull();
  });

  it('does not bind a non-loopback address', async () => {
    expect(() => createNodeListener({ host: '0.0.0.0', port: 0, dispatcher: createNodeDispatcher() }))
      .toThrow(/loopback/);
  });
});
