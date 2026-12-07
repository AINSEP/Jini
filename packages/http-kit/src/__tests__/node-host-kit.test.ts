import { once } from 'node:events';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as bridge from '../node-bridge.js';
import * as tracking from '../observability.js';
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

function wire({ base, path = '/', method = 'GET', headers, chunks = [] }: {
  base: string; path?: string; method?: string; headers?: string[]; chunks?: string[];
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
    req.end();
  });
}

describe('raw byte limits and request policy', () => {
  it('returns 413 for both declared and chunked oversize before a route runs', async () => {
    const dispatcher = bridge.createNodeDispatcher();
    const handler = vi.fn(async ({ request }: { request: Request }) => new Response(await request.text()));
    dispatcher.server.route({ method: 'POST', path: '/', handler, maxBodyBytes: 4 });
    const base = await start((incoming, out) => { void dispatcher.handle({ incoming, out }); });
    expect(await wire({ base, method: 'POST', headers: ['Content-Length', '6'], chunks: ['abcdef'] }))
      .toMatchObject({ status: 413, headers: { connection: 'close' } });
    expect(await wire({ base, method: 'POST', chunks: ['ab', 'cde'] })).toMatchObject({ status: 413 });
    expect(handler).not.toHaveBeenCalled();
    expect(await wire({ base, method: 'POST', chunks: ['é', 'é'] })).toMatchObject({ status: 200, body: 'éé' });
  });

  it('keeps a distinct byte cap on routes sharing one handler, including a parser-rebuilt body', async () => {
    const dispatcher = bridge.createNodeDispatcher();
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
    const { readBoundedBody } = await import('../node-body.js');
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
    const dispatcher = bridge.createNodeDispatcher({}, { metadataPolicy: { allowMethod: ['GET'] } });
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
});

describe('raw response lifecycle', () => {
  it('adds fallback security headers and closes error responses without overwriting explicit cache policy', async () => {
    const base = await start((_incoming, out) => {
      const response = new Response('unavailable', { status: 503, headers: { 'cache-control': 'private' } });
      void bridge.sendWebResponse({ response, res: out }, { defaultHeaders: true, closeOnError: true });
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
        written = bridge.sendWebResponse({ response, res: out });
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
      void bridge.sendWebResponse({ response: new Response(body), res: out }, {
        defaultHeaders: { 'invalid header': 'value' }, closeOnError: true,
      }).catch(failed);
    });
    await expect(wire({ base })).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(failed).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(pulled).not.toHaveBeenCalled();
  });

  it('tracks matched templates, misses, and disconnects once without recording raw targets', async () => {
    expect(tracking.trackNodeRequest).toBeTypeOf('function');
    const end = vi.fn();
    const trackRequest = vi.fn<ObservabilityPort['trackRequest']>(() => ({ end }));
    const dispatcher = bridge.createNodeDispatcher();
    dispatcher.server.route({ method: 'GET', path: '/row/:id', handler: () => new Response('ok', { status: 201 }) });
    dispatcher.server.route({ method: 'GET', path: '/wait', handler: ({ request }) => new Promise((resolve) => {
      request.signal.addEventListener('abort', () => resolve(new Response('gone')));
    }) });
    const base = await start((incoming, out) => {
      const scope = tracking.trackNodeRequest({ incoming, out, observability: { trackRequest } });
      void scope.run(() => dispatcher.handle({ incoming, out }, {
        onRouteMatch: ({ pattern }) => tracking.markRequestRoute({ response: out, pattern }),
      }));
    });
    expect((await wire({ base, path: '/row/private?token=secret' })).status).toBe(201);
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
    expect(trackRequest.mock.calls.map(([input]) => input)).toEqual(
      Array.from({ length: 3 }, () => ({ method: 'GET', path: 'unmatched' })),
    );
  });
});

describe('node listener', () => {
  it('binds loopback, returns retryable overload, and aborts the active handler on forced shutdown', async () => {
    const { createNodeListener } = await import('../node-listener.js');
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
    const { createNodeListener } = await import('../node-listener.js');
    const dispatcher = bridge.createNodeDispatcher();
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
    const { createNodeListener } = await import('../node-listener.js');
    expect(() => createNodeListener({ host: '0.0.0.0', port: 0, dispatcher: bridge.createNodeDispatcher() }))
      .toThrow(/loopback/);
  });
});
