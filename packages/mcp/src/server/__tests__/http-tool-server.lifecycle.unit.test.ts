import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { createMcpHttpToolServerRuntime, startMcpHttpToolServer,
  type McpHttpToolServerHandle, type McpHttpToolServerOptions } from '../http-tool-server.adapter.js';

const required = { name: 'lifecycle', version: '1', tools: [], resolveBaseUrl: () => '' };
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

/** Exercise the native listener port without binding a socket; requests remain real Node streams. */
async function listenerHarness({ options = {}, closeError }: {
  options?: McpHttpToolServerOptions; closeError?: Error;
}) {
  const server = createServer();
  let listening = true;
  let dispatch!: (request: IncomingMessage, response: ServerResponse) => void;
  vi.spyOn(server, 'listening', 'get').mockImplementation(() => listening);
  const listen = vi.spyOn(server, 'listen').mockImplementation((...args: unknown[]) => {
    listening = true;
    const callback = args.at(-1);
    if (typeof callback === 'function') callback();
    return server;
  });
  vi.spyOn(server, 'address').mockReturnValue({ address: '127.0.0.1', family: 'IPv4', port: 4100 });
  vi.spyOn(server, 'close').mockImplementation(callback => { listening = false; callback?.(closeError); return server; });
  const host = await startMcpHttpToolServer(required, { ...options,
    createHttpServer: callback => { dispatch = callback; return server; },
  });
  return { host, server, listen, disconnect: () => { listening = false; server.emit('close'); },
    reconnect: () => { listening = true; }, dispatch };
}

function incoming({ token, method = 'POST', url = '/mcp', headers = {}, body = '{}' }: {
  token?: string; method?: string; url?: string; headers?: IncomingMessage['headers']; body?: string | null;
}) {
  const request = new IncomingMessage(new Socket());
  request.method = method;
  request.url = url;
  request.headers = { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...headers };
  if (body !== null) { request.push(body); request.push(null); }
  return { request, response: new ServerResponse(request) };
}

// A macrotask boundary drains all promise handlers without a guessed time delay.
const settled = () => new Promise<void>(resolve => setImmediate(resolve));

it.each([
  { headers: {}, method: 'POST', url: '/mcp', expected: 403 },
  { headers: { authorization: 'Bearer wrong' }, method: 'POST', url: '/mcp', expected: 403 },
  { headers: { origin: 'https://browser.example' }, method: 'POST', url: '/mcp', expected: 403 },
  { headers: {}, method: 'POST', url: '/elsewhere', expected: 404 },
  { headers: {}, method: 'GET', url: '/mcp', expected: 405 },
])('admission rejects $expected before reading the request body ($method $url)', async ({ headers, method, url, expected }) => {
  const fixture = await listenerHarness({});
  // Only the first two cases have an invalid credential; every other guard gets a valid one.
  const token = expected === 403 && headers.origin === undefined ? undefined : fixture.host.token;
  const { request, response } = incoming({ ...(token === undefined ? {} : { token }), headers, method, url });
  const iterator = vi.spyOn(request, 'iterator');
  try {
    fixture.dispatch(request, response);
    await settled();
    expect(response.statusCode).toBe(expected);
    expect(response.getHeader('Cache-Control')).toBe('no-store');
    expect(response.writableEnded).toBe(true);
    expect(iterator).not.toHaveBeenCalled();
    if (expected === 405) expect(response.getHeader('Allow')).toBe('POST');
  } finally { request.destroy(); await fixture.host.close({}); }
});

it('a missing method is refused and shutdown refuses further admission', async () => {
  const fixture = await listenerHarness({ options: { sessionMode: true } });
  const first = incoming({ token: fixture.host.token });
  first.request.method = undefined;
  fixture.dispatch(first.request, first.response);
  await settled();
  expect(first.response.statusCode).toBe(405);
  expect(first.response.getHeader('Allow')).toBe('POST, GET, DELETE');
  await fixture.host.close({});
  const after = incoming({ token: fixture.host.token });
  const iterator = vi.spyOn(after.request, 'iterator');
  fixture.dispatch(after.request, after.response);
  await settled();
  expect(after.response.statusCode).toBe(503);
  expect(iterator).not.toHaveBeenCalled();
  first.request.destroy();
  after.request.destroy();
});

it('the seventeenth in-flight request is refused before reading, then freed slots admit new requests', async () => {
  const fixture = await listenerHarness({});
  const accepted = Array.from({ length: 16 }, () => incoming({ token: fixture.host.token, body: null }));
  const overflow = incoming({ token: fixture.host.token });
  const overflowRead = vi.spyOn(overflow.request, 'iterator');
  try {
    for (const entry of accepted) fixture.dispatch(entry.request, entry.response);
    expect(accepted.every(entry => !entry.response.writableEnded)).toBe(true);
    fixture.dispatch(overflow.request, overflow.response);
    await settled();
    expect(overflow.response.statusCode).toBe(503);
    expect(overflowRead).not.toHaveBeenCalled();
    // Complete with malformed JSON so these requests stop at the parser, before SDK dispatch.
    for (const entry of accepted) { entry.request.push('{invalid'); entry.request.push(null); }
    await settled();
    expect(accepted.map(entry => entry.response.statusCode)).toEqual(Array(16).fill(400));
    const next = incoming({ token: fixture.host.token, body: '{invalid' });
    fixture.dispatch(next.request, next.response);
    await settled();
    expect(next.response.statusCode).toBe(400);
    expect(next.response.writableEnded).toBe(true);
    next.request.destroy();
  } finally {
    for (const entry of accepted) entry.request.destroy();
    overflow.request.destroy();
    await fixture.host.close({});
  }
});

it('a session GET accepted before connection completes is refused if shutdown wins the race', async () => {
  let resolveBaseUrl!: (url: string) => void;
  const baseUrl = new Promise<string>(resolve => { resolveBaseUrl = resolve; });
  // Keep the transport connection pending at the real host's URL-resolution seam.
  const server = createServer();
  let dispatch!: (request: IncomingMessage, response: ServerResponse) => void;
  vi.spyOn(server, 'listen').mockImplementation((...args: unknown[]) => {
    const callback = args.at(-1);
    if (typeof callback === 'function') callback();
    return server;
  });
  vi.spyOn(server, 'address').mockReturnValue({ address: '127.0.0.1', family: 'IPv4', port: 4100 });
  vi.spyOn(server, 'close').mockImplementation(callback => { callback?.(); return server; });
  const host = await startMcpHttpToolServer({ ...required, resolveBaseUrl: () => baseUrl }, {
    sessionMode: true, createHttpServer: callback => { dispatch = callback; return server; },
  });
  const { request, response } = incoming({ token: host.token, method: 'GET' });
  dispatch(request, response);
  const closing = host.close({});
  resolveBaseUrl('http://daemon.invalid');
  try {
    await closing;
    expect(response.statusCode).toBe(503);
    expect(response.writableEnded).toBe(true);
  } finally { request.destroy(); await host.close({}); }
});

it.each([true, false])('a failed response after headers destroys the stream (diagnostics enabled=%s)', async diagnostics => {
  const warn = vi.fn();
  const fixture = await listenerHarness({ options: diagnostics ? { warn } : {} });
  const { request, response } = incoming({ token: fixture.host.token });
  response.writeHead(200);
  const writeHead = vi.spyOn(response, 'writeHead');
  const destroy = vi.spyOn(response, 'destroy');
  vi.spyOn(request, 'iterator').mockImplementation(() => { throw new Error('private stream failure'); });
  try {
    fixture.dispatch(request, response);
    await settled();
    expect(destroy).toHaveBeenCalledExactlyOnceWith();
    expect(response.destroyed).toBe(true);
    expect(writeHead).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual(diagnostics ? [[expect.stringMatching(/^Dispatch MCP HTTP request \(error ERR-/)]] : []);
  } finally { request.destroy(); await fixture.host.close({}); }
});

it('listener errors share one repair, and an independently recovered listener is not rebound', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const warn = vi.fn();
  const fixture = await listenerHarness({ options: { warn } });
  try {
    fixture.server.emit('error', new Error('still listening'));
    expect(vi.getTimerCount()).toBe(0);
    fixture.disconnect();
    fixture.server.emit('error', new Error('same outage'));
    expect(warn).toHaveBeenCalledExactlyOnceWith('MCP HTTP listener unavailable; retrying automatically');
    expect(vi.getTimerCount()).toBe(1);
    fixture.reconnect();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.listen.mock.calls).toEqual([[0, '127.0.0.1', expect.any(Function)]]);
    fixture.disconnect();
    await fixture.host.close({});
    fixture.server.emit('close');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.listen).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally { await fixture.host.close({}); }
});

it.each(['EIO', 'ERR_SERVER_NOT_RUNNING'])('listener close handles %s with an idempotent shutdown promise', async code => {
  const failure = Object.assign(new Error('close failed'), { code });
  const fixture = await listenerHarness({ closeError: failure });
  const closing = fixture.host.close({});
  const outcome = code === 'EIO' ? expect(closing).rejects.toBe(failure) : expect(closing).resolves.toBeUndefined();
  expect(fixture.host.close({})).toBe(closing);
  await outcome;
});

it.each([null, 'pipe-name'])('startup rejects a listener with non-TCP address %s', async address => {
  const server = createServer();
  vi.spyOn(server, 'listen').mockImplementation((...args: unknown[]) => {
    const callback = args.at(-1);
    if (typeof callback === 'function') callback();
    return server;
  });
  vi.spyOn(server, 'address').mockReturnValue(address);
  await expect(startMcpHttpToolServer(required, { createHttpServer: () => server }))
    .rejects.toThrow(new Error('MCP HTTP listener has no TCP address'));
});

it('a failed bind settling after shutdown schedules no repair or capability delivery', async () => {
  vi.useFakeTimers();
  let reject!: (error: Error) => void;
  const start = vi.fn(() => new Promise<McpHttpToolServerHandle>((_resolve, fail) => { reject = fail; }));
  const warn = vi.fn();
  const listener = vi.fn();
  const runtime = createMcpHttpToolServerRuntime(required, { start, warn });
  runtime.subscribe({ listener });
  const capability = runtime.capability({});
  const closing = runtime.close({});
  reject(new Error('bind failed after close'));
  expect(await capability).toBeUndefined();
  await closing;
  expect(warn).not.toHaveBeenCalled();
  expect(listener).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  const stop = runtime.subscribe({ listener });
  stop();
  expect(await runtime.capability({})).toBeUndefined();
  expect(start).toHaveBeenCalledExactlyOnceWith(required, { warn });
});

it('unsubscribe prevents queued delivery of an already bound capability', async () => {
  const host = { url: 'http://127.0.0.1:4100/mcp', token: 'capability', close: vi.fn(async () => {}) };
  const start = vi.fn(async () => host);
  const runtime = createMcpHttpToolServerRuntime(required, { start });
  const listener = vi.fn();
  try {
    expect(await runtime.capability({})).toEqual({ url: host.url, token: host.token });
    const unsubscribe = runtime.subscribe({ listener });
    unsubscribe();
    await settled();
    expect(listener).not.toHaveBeenCalled();
    expect(await runtime.capability({})).toEqual({ url: host.url, token: host.token });
    expect(start).toHaveBeenCalledTimes(1);
  } finally { await runtime.close({}); }
  expect(host.close).toHaveBeenCalledExactlyOnceWith({});
});

it('an unsubscribed in-flight delivery rejection cannot schedule a retry', async () => {
  vi.useFakeTimers();
  let reject!: (error: Error) => void;
  const listener = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
  const warn = vi.fn();
  const runtime = createMcpHttpToolServerRuntime(required, { warn, start: async () => ({
    url: 'http://127.0.0.1:4100/mcp', token: 'capability', close: async () => {},
  }) });
  const unsubscribe = runtime.subscribe({ listener });
  try {
    await runtime.capability({});
    expect(listener).toHaveBeenCalledExactlyOnceWith({ url: 'http://127.0.0.1:4100/mcp', token: 'capability' });
    unsubscribe();
    reject(new Error('delivery failed after unsubscribe'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally { await runtime.close({}); }
});
