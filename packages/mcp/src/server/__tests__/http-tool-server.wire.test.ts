import { createServer, request, type ClientRequest, type Server } from 'node:http';
import { once } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startMcpHttpToolServer } from '../http-tool-server.adapter.js';
import { createMcpHttpToolServerRuntime } from '../http-tool-server.adapter.js';
import type { McpToolDef } from '../tool-protocol.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

it('an embedding waiting during initial bind failure receives the recovered capability', async () => {
  vi.useFakeTimers();
  let attempts = 0;
  const delivered: string[] = [];
  const runtime = createMcpHttpToolServerRuntime({ name: 'host', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    start: async () => {
      if (++attempts === 1) throw new Error('bind failed');
      return { url: 'http://127.0.0.1:49001/mcp', token: 'private', close: async () => {} };
    },
  });
  try {
    const stop = runtime.subscribe({ listener: capability => { delivered.push(capability.url); } });
    expect(await runtime.capability({})).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(delivered).toEqual(['http://127.0.0.1:49001/mcp']);
    stop();
    const unsubscribe = runtime.subscribe({ listener: capability => { delivered.push(capability.url); } });
    await Promise.resolve();
    unsubscribe();
    expect(delivered).toHaveLength(2);
  } finally { await runtime.close({}); vi.useRealTimers(); }
});

it('capability delivery retries failures and unsubscribe cancels further delivery', async () => {
  vi.useFakeTimers();
  const listener = vi.fn().mockRejectedValueOnce(new Error('site not ready')).mockResolvedValue(undefined);
  const runtime = createMcpHttpToolServerRuntime({ name: 'host', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    start: async () => ({ url: 'http://127.0.0.1:49001/mcp', token: 'private', close: async () => {} }),
  });
  try {
    const stop = runtime.subscribe({ listener });
    await runtime.capability({});
    await vi.advanceTimersByTimeAsync(1000);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(listener).toHaveBeenCalledTimes(2);
  } finally { await runtime.close({}); vi.useRealTimers(); }
});

async function host(tools: readonly McpToolDef[]) {
  const server = await startMcpHttpToolServer({ name: 'wire-host', version: '1', tools, resolveBaseUrl: () => '' });
  cleanup.push(() => server.close({}));
  return server;
}

async function connect(server: Awaited<ReturnType<typeof host>>) {
  const client = new Client({ name: 'wire-client', version: '1' });
  cleanup.push(() => client.close());
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: { Authorization: `Bearer ${server.token}` } },
  });
  await client.connect(transport as Transport);
  expect(transport.sessionId).toBeUndefined();
  return client;
}

it('SDK initialize list and call preserve tool-host behavior', async () => {
  const handler = vi.fn(({ args }: { args: Record<string, unknown> }) => ({
    content: [{ type: 'text', text: `Hello ${args.name}` }], structuredContent: { name: args.name },
  }));
  const tool: McpToolDef = { name: 'greet', description: 'Greeting', annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false }, handler };
  const server = await host([tool]);
  const client = await connect(server);
  expect(client.getServerCapabilities()).toEqual({ tools: {} });
  expect((await client.listTools()).tools).toEqual([{ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations }]);
  expect(await client.callTool({ name: 'greet', arguments: { name: 'Ada' } })).toEqual({
    content: [{ type: 'text', text: 'Hello Ada' }], structuredContent: { name: 'Ada' },
  });
  expect((await client.callTool({ name: 'greet', arguments: { name: 12 } })).isError).toBe(true);
  expect((await client.callTool({ name: 'absent', arguments: {} })).isError).toBe(true);
  expect(handler).toHaveBeenCalledTimes(1);
});

it('HTTP hosting never reads process stdin', async () => {
  // A getter catches even acquiring stdin, which a listener-spy alone would miss.
  const stdin = vi.spyOn(process, 'stdin', 'get').mockImplementation(() => { throw new Error('HTTP acquired stdin'); });
  try {
    const server = await host([]);
    const client = await connect(server);
    expect((await client.listTools()).tools).toEqual([]);
    await client.close();
    await server.close({});
    expect(stdin).not.toHaveBeenCalled();
  } finally { stdin.mockRestore(); }
});

it('oversized authenticated input never reaches a tool', async () => {
  const handler = vi.fn(() => 'should not run');
  const server = await host([{ name: 'write', description: 'Write', inputSchema: { type: 'object' }, handler }]);
  const response = await fetch(server.url, { method: 'POST', headers: {
    Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
  }, body: ' '.repeat(1_000_001) });
  expect(response.status).toBe(413);
  await response.body?.cancel();
  expect(handler).not.toHaveBeenCalled();
});

it('listener recovery preserves the exact runtime endpoint and credential', async () => {
  let listener!: Server;
  const server = await startMcpHttpToolServer({ name: 'repair', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    createHttpServer: handler => { listener = createServer(handler); return listener; },
  });
  cleanup.push(() => server.close({}));
  const client = await connect(server);
  expect((await client.listTools()).tools).toEqual([]);
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    await new Promise<void>(resolve => listener.close(() => resolve()));
    const listening = once(listener, 'listening');
    await vi.advanceTimersByTimeAsync(1000);
    await listening;
  } finally { vi.useRealTimers(); }
  expect((await client.listTools()).tools).toEqual([]);
});

it('closing the listener drains accepted tool work without cutting it off', async () => {
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const server = await host([{ name: 'slow', description: 'Slow work', inputSchema: { type: 'object' },
    handler: async () => { enter(); await gate; return 'completed'; },
  }]);
  const client = await connect(server);
  const call = client.callTool({ name: 'slow', arguments: {} });
  await entered;
  let closed = false;
  const closing = server.close({}).then(() => { closed = true; });
  try {
    await Promise.resolve();
    expect(closed).toBe(false);
  } finally { release(); }
  expect((await call).content).toEqual([{ type: 'text', text: 'completed' }]);
  await closing;
  expect(closed).toBe(true);
});

it('initial listener failure repairs without a manual reconnect', async () => {
  const { createMcpHttpToolServerRuntime } = await import('../http-tool-server.adapter.js');
  const close = vi.fn(async () => {});
  const warn = vi.fn();
  const start = vi.fn().mockRejectedValueOnce(new Error('private native detail')).mockResolvedValue({
    url: 'http://127.0.0.1:4100/mcp', token: 'a'.repeat(64), close,
  });
  const runtime = createMcpHttpToolServerRuntime({ name: 'repair', version: '1', tools: [], resolveBaseUrl: () => '' }, { start, warn });
  cleanup.push(() => runtime.close({}));
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    expect(await runtime.capability({})).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('MCP HTTP listener unavailable; retrying automatically');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await runtime.capability({})).toEqual({ url: 'http://127.0.0.1:4100/mcp', token: 'a'.repeat(64) });
    expect(start).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});


it('serves resources through the adapted HTTP SDK connection', async () => {
  const server = await startMcpHttpToolServer({ name: 'resource-host', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    resources: [{ uri: 'jini://http', name: 'HTTP', read: () => ({ text: 'resource body' }) }],
  });
  cleanup.push(() => server.close({}));
  const client = await connect(server);
  expect((await client.listResources()).resources).toEqual([{ uri: 'jini://http', name: 'HTTP' }]);
  expect((await client.readResource({ uri: 'jini://http' })).contents).toEqual([{ uri: 'jini://http', text: 'resource body' }]);
});

it('rejects malformed authenticated JSON without poisoning the next SDK request', async () => {
  const handler = vi.fn(() => 'ready');
  const server = await host([{ name: 'status', description: 'Status', inputSchema: { type: 'object' }, handler }]);
  const invalid = await fetch(server.url, { method: 'POST', headers: {
    Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
  }, body: '{"jsonrpc":' });
  expect(invalid.status).toBe(400);
  expect(await invalid.text()).toBe('');
  expect(handler).not.toHaveBeenCalled();
  const client = await connect(server);
  expect((await client.callTool({ name: 'status', arguments: {} })).content).toEqual([{ type: 'text', text: 'ready' }]);
});

it('a request stream failure yields an empty 500 with value-free diagnostics', async () => {
  const warn = vi.fn();
  const server = await startMcpHttpToolServer({ name: 'input-failure', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    warn,
    createHttpServer: listener => createServer((request, response) => {
      vi.spyOn(request, 'iterator').mockImplementationOnce(() => { throw new Error('private request stream detail'); });
      listener(request, response);
    }),
  });
  cleanup.push(() => server.close({}));
  const response = await fetch(server.url, { method: 'POST', headers: {
    Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json',
  }, body: '{}' });
  expect(response.status).toBe(500);
  expect(await response.text()).toBe('');
  expect(warn).toHaveBeenCalledExactlyOnceWith('MCP HTTP request failed');
});

it.each([
  { label: 'missing authorization', auth: 'absent', origin: false, path: '/mcp', method: 'POST', status: 403, allow: null },
  { label: 'same-length wrong token', auth: 'wrong', origin: false, path: '/mcp', method: 'POST', status: 403, allow: null },
  { label: 'browser origin', auth: 'valid', origin: true, path: '/mcp', method: 'POST', status: 403, allow: null },
  { label: 'foreign path', auth: 'valid', origin: false, path: '/other', method: 'POST', status: 404, allow: null },
  { label: 'stateless GET', auth: 'valid', origin: false, path: '/mcp', method: 'GET', status: 405, allow: 'POST' },
])('refuses $label before dispatching a tool', async ({ auth, origin, path, method, status, allow }) => {
  const handler = vi.fn(() => 'must not run');
  const server = await host([{ name: 'read', description: 'Read', inputSchema: { type: 'object' }, handler }]);
  const headers: Record<string, string> = {};
  if (auth !== 'absent') headers.Authorization = `Bearer ${auth === 'wrong' ? 'g'.repeat(server.token.length) : server.token}`;
  if (origin) headers.Origin = 'https://browser.example';
  const response = await fetch(new URL(path, server.url), { method, headers, ...(method === 'POST' ? { body: '{invalid' } : {}) });
  expect(response.status).toBe(status);
  expect(response.headers.get('allow')).toBe(allow);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.text()).toBe('');
  expect(handler).not.toHaveBeenCalled();
});

it('session mode advertises exactly its supported HTTP methods', async () => {
  const server = await startMcpHttpToolServer({ name: 'session-methods', version: '1', tools: [], resolveBaseUrl: () => '' }, { sessionMode: true });
  cleanup.push(() => server.close({}));
  const response = await fetch(server.url, { method: 'PUT', headers: { Authorization: `Bearer ${server.token}` } });
  expect(response.status).toBe(405);
  expect(response.headers.get('allow')).toBe('POST, GET, DELETE');
  expect(await response.text()).toBe('');
});

it('refuses a seventeenth authenticated request while sixteen bodies are still being received', async () => {
  let listener!: Server;
  let received = 0;
  let announce!: () => void;
  const allReceived = new Promise<void>(resolve => { announce = resolve; });
  const server = await startMcpHttpToolServer({ name: 'request-cap', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    createHttpServer: handle => {
      listener = createServer((req, res) => { handle(req, res); if (++received === 16) announce(); });
      return listener;
    },
  });
  // Permit more sockets at the embedding boundary so this isolates the request-admission cap.
  listener.maxConnections = 32;
  const requests: ClientRequest[] = [];
  const responses: Array<Promise<number | undefined>> = [];
  try {
    for (let i = 0; i < 16; i++) {
      const req = request(server.url, { method: 'POST', agent: false, headers: { Authorization: `Bearer ${server.token}` } });
      requests.push(req);
      responses.push(new Promise((resolve, reject) => {
        req.once('error', reject);
        req.once('response', res => { res.resume(); res.once('end', () => resolve(res.statusCode)); });
      }));
      req.write('{');
    }
    await allReceived;
    const refused = await fetch(server.url, { method: 'POST', headers: { Authorization: `Bearer ${server.token}` }, body: '{}' });
    expect(refused.status).toBe(503);
    expect(await refused.text()).toBe('');
    for (const req of requests) req.end();
    expect(await Promise.all(responses)).toEqual(Array(16).fill(400));
  } finally {
    for (const req of requests) if (!req.writableEnded) req.end();
    await Promise.allSettled(responses);
    await server.close({});
  }
});

it('closing during a pending bind drains the winning handle without publishing a capability', async () => {
  let finishBind!: (handle: Awaited<ReturnType<typeof startMcpHttpToolServer>>) => void;
  const bound = new Promise<Awaited<ReturnType<typeof startMcpHttpToolServer>>>(resolve => { finishBind = resolve; });
  const start = vi.fn(() => bound);
  const close = vi.fn(async () => {});
  const delivered = vi.fn();
  const runtime = createMcpHttpToolServerRuntime({ name: 'pending-bind', version: '1', tools: [], resolveBaseUrl: () => '' }, { start });
  const stop = runtime.subscribe({ listener: delivered });
  const first = runtime.capability({}), second = runtime.capability({});
  const closing = runtime.close({});
  expect(start).toHaveBeenCalledTimes(1);
  finishBind({ url: 'http://127.0.0.1:49001/mcp', token: 'private', close });
  try {
    expect(await Promise.all([first, second])).toEqual([undefined, undefined]);
    await closing;
    stop();
    runtime.subscribe({ listener: delivered })();
    expect(await runtime.capability({})).toBeUndefined();
    expect(close.mock.calls).toEqual([[{}]]);
    expect(delivered).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
  } finally { await runtime.close({}); }
});

it('a bind failure after shutdown does not schedule listener repair', async () => {
  vi.useFakeTimers();
  let failBind!: (error: Error) => void;
  const bound = new Promise<Awaited<ReturnType<typeof startMcpHttpToolServer>>>((_resolve, reject) => { failBind = reject; });
  const start = vi.fn(() => bound);
  const warn = vi.fn();
  const runtime = createMcpHttpToolServerRuntime({ name: 'late-failure', version: '1', tools: [], resolveBaseUrl: () => '' }, { start, warn });
  const pending = runtime.capability({});
  const closing = runtime.close({});
  failBind(new Error('private bind failure'));
  try {
    expect(await pending).toBeUndefined();
    await closing;
    expect(warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(start).toHaveBeenCalledTimes(1);
  } finally { await runtime.close({}); vi.useRealTimers(); }
});

it('unsubscribe prevents queued delivery and suppresses retries of a cancelled failing delivery', async () => {
  vi.useFakeTimers();
  const close = vi.fn(async () => {});
  const start = vi.fn(async () => ({ url: 'http://127.0.0.1:49001/mcp', token: 'private', close }));
  const warn = vi.fn();
  const runtime = createMcpHttpToolServerRuntime({ name: 'deliver', version: '1', tools: [], resolveBaseUrl: () => '' }, { start, warn });
  try {
    expect(await runtime.capability({})).toEqual({ url: 'http://127.0.0.1:49001/mcp', token: 'private' });
    const queued = vi.fn();
    runtime.subscribe({ listener: queued })();
    let stop!: () => void;
    const failing = vi.fn(async () => { stop(); throw new Error('subscriber closed'); });
    stop = runtime.subscribe({ listener: failing });
    await vi.advanceTimersByTimeAsync(0);
    expect(queued).not.toHaveBeenCalled();
    expect(failing.mock.calls).toEqual([[{ url: 'http://127.0.0.1:49001/mcp', token: 'private' }]]);
    expect(warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(start).toHaveBeenCalledTimes(1);
  } finally { await runtime.close({}); vi.useRealTimers(); }
});

it('a native listener close error is propagated to the embedding', async () => {
  let listener!: Server;
  const server = await startMcpHttpToolServer({ name: 'close-error', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    createHttpServer: handler => { listener = createServer(handler); return listener; },
  });
  const error = Object.assign(new Error('native close failed'), { code: 'EIO' });
  const close = vi.spyOn(listener, 'close').mockImplementationOnce(callback => { callback?.(error); return listener; });
  try { await expect(server.close({})).rejects.toBe(error); }
  finally {
    close.mockRestore();
    await new Promise<void>(resolve => listener.close(() => resolve()));
  }
});

it('shutdown refuses a request accepted by the embedding but not yet dispatched', async () => {
  let announce!: () => void;
  const received = new Promise<void>(resolve => { announce = resolve; });
  let deliver!: () => void;
  const handler = vi.fn(() => 'must not run');
  const server = await startMcpHttpToolServer({ name: 'late-request', version: '1', resolveBaseUrl: () => '',
    tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object' }, handler }],
  }, { createHttpServer: handle => createServer((req, res) => { deliver = () => handle(req, res); announce(); }) });
  const response = fetch(server.url, { method: 'POST', headers: { Authorization: `Bearer ${server.token}` }, body: '{}' });
  await received;
  const closing = server.close({});
  deliver();
  try {
    const refused = await response;
    expect(refused.status).toBe(503);
    expect(await refused.text()).toBe('');
    expect(handler).not.toHaveBeenCalled();
    await closing;
  } finally { await server.close({}); }
});

it('refuses a session GET when shutdown starts while its SDK connection is pending', async () => {
  let announce!: () => void;
  let release!: (url: string) => void;
  const entered = new Promise<void>(resolve => { announce = resolve; });
  const baseUrl = new Promise<string>(resolve => { release = resolve; });
  const resolveBaseUrl = vi.fn(() => { announce(); return baseUrl; });
  const warn = vi.fn();
  const server = await startMcpHttpToolServer({ name: 'pending-session', version: '1', tools: [], resolveBaseUrl }, { sessionMode: true, warn });
  const response = fetch(server.url, { headers: { Authorization: `Bearer ${server.token}`, Accept: 'text/event-stream' } });
  try {
    await entered;
    const closing = server.close({});
    release('http://127.0.0.1:49001');
    const refused = await response;
    expect(refused.status).toBe(503);
    expect(await refused.text()).toBe('');
    await closing;
    expect(resolveBaseUrl.mock.calls).toEqual([[]]);
    expect(warn.mock.calls).toEqual([]);
  } finally { release('http://127.0.0.1:49001'); await server.close({}); }
});

it('listener repair coalesces repeated errors and respects an embedding that already restored listening', async () => {
  let listener!: Server;
  const warn = vi.fn();
  const server = await startMcpHttpToolServer({ name: 'repair-guards', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    warn, createHttpServer: handle => { listener = createServer(handle); return listener; },
  });
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  const listen = vi.spyOn(listener, 'listen');
  try {
    listener.emit('error', new Error('embedding reports an error while still listening'));
    expect(warn.mock.calls).toEqual([]);
    await new Promise<void>(resolve => listener.close(() => resolve()));
    listener.emit('error', new Error('second report of the same listener failure'));
    expect(warn.mock.calls).toEqual([['MCP HTTP listener unavailable; retrying automatically']]);
    const listening = once(listener, 'listening');
    listener.listen(Number(new URL(server.url).port), '127.0.0.1');
    await listening;
    await vi.advanceTimersByTimeAsync(1000);
    expect(listen.mock.calls).toEqual([[Number(new URL(server.url).port), '127.0.0.1']]);
    expect(listener.listening).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally { listen.mockRestore(); await server.close({}); vi.useRealTimers(); }
});

it('a retained SDK connection failure is reported safely and does not prevent shutdown', async () => {
  const failure = new Error('private daemon resolver failure');
  const resolveBaseUrl = vi.fn(() => { throw failure; });
  const warn = vi.fn();
  let listener!: Server;
  const server = await startMcpHttpToolServer({ name: 'session-failure', version: '1', tools: [], resolveBaseUrl }, {
    sessionMode: true, warn, createHttpServer: handle => { listener = createServer(handle); return listener; },
  });
  try {
    const response = await fetch(server.url, { method: 'POST', headers: { Authorization: `Bearer ${server.token}`,
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{}' });
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('');
    expect(warn.mock.calls).toEqual([['MCP HTTP request failed']]);
    expect(resolveBaseUrl.mock.calls).toEqual([[]]);
    await server.close({});
    expect(listener.listening).toBe(false);
  } finally { await server.close({}); }
});

it('a body-read failure after headers were sent destroys the response instead of writing another status', async () => {
  const warn = vi.fn();
  let announceClose!: (destroyed: boolean) => void;
  const closed = new Promise<boolean>(resolve => { announceClose = resolve; });
  const server = await startMcpHttpToolServer({ name: 'partial-response', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    warn, createHttpServer: handle => createServer((req, res) => {
      res.once('close', () => announceClose(res.destroyed));
      const iterator = vi.spyOn(req, 'iterator').mockImplementationOnce(() => {
        res.writeHead(202); res.flushHeaders();
        throw new Error('private stream failure');
      });
      handle(req, res);
      iterator.mockRestore();
    }),
  });
  try {
    const response = fetch(server.url, { method: 'POST', headers: { Authorization: `Bearer ${server.token}` }, body: '{}' });
    await expect(response.then(reply => reply.text())).rejects.toBeInstanceOf(TypeError);
    expect(await closed).toBe(true);
    expect(warn.mock.calls).toEqual([['MCP HTTP request failed']]);
  } finally { await server.close({}); }
});

it('startup refuses a listener that the embedding closed during its listening event', async () => {
  let listener!: Server;
  let closed!: Promise<void>;
  const starting = startMcpHttpToolServer({ name: 'bind-close-race', version: '1', tools: [], resolveBaseUrl: () => '' }, {
    createHttpServer: handle => {
      listener = createServer(handle);
      closed = new Promise<void>(resolve => listener.once('close', () => resolve()));
      listener.once('listening', () => listener.close());
      return listener;
    },
  });
  await expect(starting).rejects.toThrow(new Error('MCP HTTP listener has no TCP address'));
  await closed;
  expect(listener.listening).toBe(false);
});
