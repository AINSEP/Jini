import { createServer, request as httpRequest, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { createNodeDispatcher, type NodeDispatcher, type NodeDispatchOptions } from '../node-bridge.js';

let open: HttpServer | undefined;
afterEach(async () => {
  const server = open;
  open = undefined;
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

async function serve({ dispatcher, hostFallback = false }: { dispatcher: NodeDispatcher; hostFallback?: boolean }): Promise<string> {
  const server = createServer((incoming, out) => {
    const options: NodeDispatchOptions = hostFallback ? { next: () => { out.statusCode = 418; out.end('host fallback'); } } : {};
    void dispatcher.handle({ incoming, out }, options);
  });
  open = server;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('node bridge unmatched request hook', () => {
  it('awaits a fallback with the real request body, query and headers', async () => {
    const dispatcher = createNodeDispatcher({}, { onUnmatched: async ({ request }) => Response.json({
      method: request.method, path: new URL(request.url).pathname, query: new URL(request.url).search,
      header: request.headers.get('x-demo'), body: await request.text(),
    }, { status: 202 }) });
    const response = await fetch(`${await serve({ dispatcher })}/fallback?view=full`, {
      method: 'POST', headers: { 'x-demo': 'notes' }, body: 'hello',
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ method: 'POST', path: '/fallback', query: '?view=full', header: 'notes', body: 'hello' });
  });

  it('keeps the plain 404 when the fallback declines', async () => {
    const hook = vi.fn(() => undefined);
    const dispatcher = createNodeDispatcher({}, { onUnmatched: hook });
    const response = await fetch(`${await serve({ dispatcher })}/missing`);
    expect([response.status, await response.text()]).toEqual([404, 'Not Found']);
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('keeps matched routes and their 405 Allow answers ahead of the fallback', async () => {
    const hook = vi.fn(() => new Response('fallback'));
    const dispatcher = createNodeDispatcher({}, { onUnmatched: hook });
    dispatcher.server.route({ method: 'GET', path: '/known', handler: () => new Response('route') });
    const base = await serve({ dispatcher });
    expect(await (await fetch(`${base}/known`)).text()).toBe('route');
    const wrong = await fetch(`${base}/known`, { method: 'POST' });
    expect([wrong.status, wrong.headers.get('allow'), await wrong.text()]).toEqual([405, 'GET, HEAD', 'Method Not Allowed']);
    expect(hook).not.toHaveBeenCalled();
  });

  it('cancels a fallback HEAD body while preserving status and separate cookies', async () => {
    const cancel = vi.fn();
    const dispatcher = createNodeDispatcher({}, { onUnmatched: () => {
      const headers = new Headers({ 'content-type': 'text/plain' });
      headers.append('set-cookie', 'a=1');
      headers.append('set-cookie', 'b=2');
      return new Response(new ReadableStream<Uint8Array>({ cancel }), { status: 202, headers });
    } });
    const response = await fetch(`${await serve({ dispatcher })}/admin/`, { method: 'HEAD' });
    expect([response.status, response.headers.get('content-type'), await response.text()]).toEqual([202, 'text/plain', '']);
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('aborts a waiting fallback when its client disconnects', async () => {
    let entered!: () => void;
    let aborted!: (value: boolean) => void;
    const ready = new Promise<void>((resolve) => { entered = resolve; });
    const sawAbort = new Promise<boolean>((resolve) => { aborted = resolve; });
    const dispatcher = createNodeDispatcher({}, { onUnmatched: ({ request }) => new Promise<Response>((resolve) => {
      request.signal.addEventListener('abort', () => {
        aborted(request.signal.aborted);
        resolve(new Response('late'));
      }, { once: true });
      entered();
    }) });
    const request = httpRequest(`${await serve({ dispatcher })}/waiting`);
    request.on('error', () => undefined);
    request.end();
    try {
      await ready;
      request.destroy();
      expect(await sawAbort).toBe(true);
    } finally {
      request.destroy();
    }
  });

  it.each(['throw', 'reject'] as const)('reports a fallback %s once with a safe caller reference', async (mode) => {
    const failure = new Error('private database path /secret/notes.db');
    const record = vi.fn<ErrorReporter['record']>(() => ({ errorId: 'ERR-AAAA-BBBB-CCCC-0001' }));
    const dispatcher = createNodeDispatcher({}, { reporter: { record }, onUnmatched: () => {
      if (mode === 'throw') throw failure;
      return Promise.reject(failure);
    } });
    const response = await fetch(`${await serve({ dispatcher })}/admin/`);
    expect([response.status, await response.text()]).toEqual([
      500, "The server could not finish this request. Reference: ERR-AAAA-BBBB-CCCC-0001. Try again; if it keeps failing, send this reference to the site's owner.",
    ]);
    expect(record.mock.calls).toEqual([[{ error: failure, step: 'Handle request', operation: 'http.route' }]]);
  });

  it('leaves unmatched requests to the host when next is provided', async () => {
    const hook = vi.fn(() => new Response('must not answer'));
    const dispatcher = createNodeDispatcher({}, { onUnmatched: hook });
    const response = await fetch(`${await serve({ dispatcher, hostFallback: true })}/missing`);
    expect([response.status, await response.text()]).toEqual([418, 'host fallback']);
    expect(hook).not.toHaveBeenCalled();
  });

  it('refuses an invalid Host before calling the fallback', async () => {
    const hook = vi.fn(() => new Response('must not answer'));
    const dispatcher = createNodeDispatcher({}, { onUnmatched: hook });
    const base = await serve({ dispatcher });
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(`${base}/missing`, { headers: { host: '[' } }, (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      });
      request.on('error', reject);
      request.end();
    });
    expect(status).toBe(400);
    expect(hook).not.toHaveBeenCalled();
  });
});
