import { describe, expect, it, vi } from 'vitest';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '../adapters/sdk-wire.js';
import { createCommandSurface, createMcpHttpHandler, createNodeMcpHttpHandler, META_TOOLS,
  type McpHttpBodyRejection, type McpHttpHandlerOptions } from '../../index.js';

const ENDPOINT = 'https://fixture.test/mcp';
const PROTOCOL_VERSION = '2025-11-25';
const SCHEMA = { type: 'object' as const, properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false };
const TOO_LARGE = { ok: false, code: 'invalid_input', message: 'The request is too large.' };

function post(body: string | ReadableStream<Uint8Array>, headers?: HeadersInit): Request {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('accept', 'application/json, text/event-stream');
  requestHeaders.set('content-type', 'application/json');
  requestHeaders.set('mcp-protocol-version', PROTOCOL_VERSION);
  const init: RequestInit & { duplex?: 'half' } = { method: 'POST', headers: requestHeaders, body };
  if (typeof body !== 'string') init.duplex = 'half';
  return new Request(ENDPOINT, init);
}

function rpc({ method, id, params }: { method: string; id: number; params?: Record<string, unknown> }, headers?: HeadersInit): Request {
  return post(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }), headers);
}

type Context = { principal: string; ownerOnly: string };

function fixture(options: Partial<Omit<McpHttpHandlerOptions<Context>, 'resolveContext'>> = {}) {
  const call = vi.fn(async (_request: { name: string; input?: unknown; signal?: AbortSignal }, _options: { context: Context }): Promise<CallToolResult> =>
    ({ content: [{ type: 'text', text: 'record opened' }] }));
  const resolveContext = vi.fn((request: Request): Context | Response => {
    const principal = request.headers.get('x-fixture-principal');
    return principal === null ? new Response('Authenticate first.', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } })
      : { principal, ownerOnly: `credential-for-${principal}` };
  });
  const handler = createMcpHttpHandler({
    providerTools: [{ id: 'records.open', description: 'Open a record.', inputSchema: SCHEMA }], call,
  }, { resolveContext, ...options });
  return { handler, call, resolveContext };
}

describe('Fetch MCP HTTP command handler', () => {
  it('initializes and lists model-facing tools on separate stateless POST requests', async () => {
    const { handler, call, resolveContext } = fixture();
    const requestHeaders = { 'x-fixture-principal': 'first' };
    const initialized = await handler(rpc({ method: 'initialize', id: 1, params: {
      protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'wire-fixture', version: '1' },
    } }, requestHeaders));
    expect(initialized.status).toBe(200);
    expect(initialized.headers.get('mcp-session-id')).toBeNull();
    const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(await initialized.json()).toMatchObject({ jsonrpc: '2.0', id: 1,
      result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'jini-mcp', version } } });

    const listed = await handler(rpc({ method: 'tools/list', id: 2 }, requestHeaders));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ jsonrpc: '2.0', id: 2, result: { tools: [
      { name: 'records.open', description: 'Open a record.', inputSchema: SCHEMA },
    ] } });
    expect(resolveContext).toHaveBeenCalledTimes(2);
    expect(call).not.toHaveBeenCalled();
  });

  it('advertises the host-provided server name and version', async () => {
    const { handler } = fixture({ serverName: 'Fixture Workspace', serverVersion: '4.2.1' });
    const initialized = await handler(rpc({ method: 'initialize', id: 1, params: {
      protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'wire-fixture', version: '1' },
    } }, { 'x-fixture-principal': 'alice' }));
    expect(await initialized.json()).toMatchObject({ result: { serverInfo: { name: 'Fixture Workspace', version: '4.2.1' } } });
  });

  it('resolves app identity for every tools/call without trusting wire metadata or returning context', async () => {
    const { handler, call } = fixture();
    const input = { id: 'record-1' };
    const send = (principal: string, id: number) => handler(rpc({ method: 'tools/call', id, params: {
      name: 'records.open', arguments: input, _meta: { context: { principal: 'forged' } },
    } }, { 'x-fixture-principal': principal }));
    const [first, second] = await Promise.all([send('alice', 1), send('bob', 2)]);
    const expectedContent = { content: [{ type: 'text', text: 'record opened' }] };
    expect(await first.json()).toEqual({ jsonrpc: '2.0', id: 1, result: expectedContent });
    expect(await second.json()).toEqual({ jsonrpc: '2.0', id: 2, result: expectedContent });
    expect(call.mock.calls).toEqual(expect.arrayContaining(['alice', 'bob'].map(principal => [
      { name: 'records.open', input, signal: expect.any(AbortSignal) }, { context: { principal, ownerOnly: `credential-for-${principal}` } },
    ])));
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed JSON-RPC through the SDK before calling a tool', async () => {
    const { handler, call } = fixture();
    const response = await handler(post('{invalid', { 'x-fixture-principal': 'alice' }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: Invalid JSON' } });
    expect(call).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'default', options: {}, limitBytes: 1_000_000 },
    { name: 'custom', options: { maxRequestBodyBytes: 256 }, limitBytes: 256 },
  ])('returns the SDK 413 when the body exceeds the $name limit', async ({ options, limitBytes }) => {
    const { handler, call } = fixture(options);
    const response = await handler(post('x'.repeat(limitBytes + 1), { 'x-fixture-principal': 'alice' }));
    expect(response.status).toBe(413);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: null, error: {
      code: -32000, message: `Payload Too Large: Request body must not exceed ${limitBytes} bytes`,
    } });
    expect(call).not.toHaveBeenCalled();
  });

  it('uses the host rejection without reading a body whose Content-Length exceeds the limit', async () => {
    const rejectRequestBody = vi.fn(async (_rejection: McpHttpBodyRejection) => Response.json(TOO_LARGE, { status: 400 }));
    const { handler, call } = fixture({ maxRequestBodyBytes: 256, rejectRequestBody });
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => controller.close());
    const request = post(new ReadableStream({ pull }, { highWaterMark: 0 }),
      { 'x-fixture-principal': 'alice', 'content-length': '257' });
    const response = await handler(request);

    expect([response.status, response.headers.get('cache-control'), await response.json()]).toEqual([400, 'no-store', TOO_LARGE]);
    expect(rejectRequestBody).toHaveBeenCalledExactlyOnceWith({ reason: 'too_large', limitBytes: 256 });
    expect(pull).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'without Content-Length', headers: {} },
    { name: 'with a short Content-Length', headers: { 'content-length': '4' } },
  ])('uses the host rejection as soon as streamed bytes exceed the limit $name', async ({ headers }) => {
    const rejectRequestBody = vi.fn((_rejection: McpHttpBodyRejection) => Response.json(TOO_LARGE, { status: 400 }));
    const { handler, call } = fixture({ maxRequestBodyBytes: 6, rejectRequestBody });
    const chunk = new TextEncoder().encode('éé');
    const chunks = [chunk, chunk];
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      const next = chunks.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(next);
    });
    const request = post(new ReadableStream({ pull }, { highWaterMark: 0 }), { ...headers, 'x-fixture-principal': 'alice' });
    const response = await handler(request);

    expect([response.status, response.headers.get('cache-control'), await response.json()]).toEqual([400, 'no-store', TOO_LARGE]);
    expect(rejectRequestBody).toHaveBeenCalledExactlyOnceWith({ reason: 'too_large', limitBytes: 6 });
    expect(pull).toHaveBeenCalledTimes(2);
    expect(call).not.toHaveBeenCalled();
  });

  it('uses the host rejection for malformed JSON and preserves its cache policy', async () => {
    const invalid = { ok: false, code: 'invalid_input', message: 'The request is not valid JSON.' };
    const rejectRequestBody = vi.fn((_rejection: McpHttpBodyRejection) =>
      Response.json(invalid, { status: 422, headers: { 'Cache-Control': 'private' } }));
    const { handler, call } = fixture({ rejectRequestBody });
    const response = await handler(post('{invalid', { 'x-fixture-principal': 'alice' }));

    expect([response.status, response.headers.get('cache-control'), await response.json()]).toEqual([422, 'private', invalid]);
    expect(rejectRequestBody).toHaveBeenCalledExactlyOnceWith({ reason: 'invalid_json' });
    expect(call).not.toHaveBeenCalled();
  });

  it('lists and calls tools with the body rejection hook configured', async () => {
    const rejectRequestBody = vi.fn((_rejection: McpHttpBodyRejection) => new Response(null, { status: 400 }));
    const { handler, call } = fixture({ rejectRequestBody });
    const headers = { 'x-fixture-principal': 'alice' };
    const listed = await handler(rpc({ method: 'tools/list', id: 1 }, headers));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [
      { name: 'records.open', description: 'Open a record.', inputSchema: SCHEMA },
    ] } });

    const input = { id: 'record-1' };
    const called = await handler(rpc({ method: 'tools/call', id: 2, params: { name: 'records.open', arguments: input } }, headers));
    expect(called.status).toBe(200);
    expect(await called.json()).toEqual({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'record opened' }] } });
    expect(call).toHaveBeenCalledExactlyOnceWith({ name: 'records.open', input, signal: expect.any(AbortSignal) },
      { context: { principal: 'alice', ownerOnly: 'credential-for-alice' } });
    expect(rejectRequestBody).not.toHaveBeenCalled();
  });

  it('returns the authentication challenge without checking the request body', async () => {
    const rejectRequestBody = vi.fn((_rejection: McpHttpBodyRejection) => new Response(null, { status: 400 }));
    const { handler } = fixture({ maxRequestBodyBytes: 1, rejectRequestBody });
    const request = post('{invalid', { 'content-length': '8' });
    const response = await handler(request);

    expect([response.status, response.headers.get('www-authenticate'), await response.text()]).toEqual([401, 'Bearer', 'Authenticate first.']);
    expect(request.bodyUsed).toBe(false);
    expect(rejectRequestBody).not.toHaveBeenCalled();
  });

  it('reports a throwing body rejection hook and returns its incident reference', async () => {
    const reference = 'ERR-0011-2233-4455-6677';
    const error = new Error('private body rejection diagnostics');
    const rejectRequestBody = vi.fn((_rejection: McpHttpBodyRejection) => { throw error; });
    const record = vi.fn((_incident: { error: unknown; step: string; operation: string }) => ({ errorId: reference }));
    const { handler, call } = fixture({ rejectRequestBody, reporter: { record } });
    const response = await handler(post('{invalid', { 'x-fixture-principal': 'alice' }));

    expect([response.status, response.headers.get('cache-control'), await response.text()]).toEqual([500, 'no-store',
      `The tool server could not reject this request body. Try again. (error ${reference})`]);
    expect(record).toHaveBeenCalledExactlyOnceWith({ error, step: 'Reject MCP HTTP request body', operation: 'mcp.http.bodyRejection' });
    expect(call).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5])('rejects maxRequestBodyBytes=%s when creating the handler', maxRequestBodyBytes => {
    expect(() => fixture({ maxRequestBodyBytes }))
      .toThrow(new RangeError(`maxRequestBodyBytes must be a positive integer, got ${maxRequestBodyBytes}`));
  });

  it('lets the shared surface handle invalid command input and preserves its structured result', async () => {
    const { handler, call } = fixture();
    const refusal = { isError: true, content: [{ type: 'text' as const, text: 'Invalid command arguments.' }],
      structuredContent: { stage: 'invalid_command_arguments' } };
    call.mockResolvedValueOnce(refusal);
    const input = { id: 17 };
    const response = await handler(rpc({ method: 'tools/call', id: 3, params: { name: 'records.open', arguments: input } },
      { 'x-fixture-principal': 'alice' }));
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 3, result: refusal });
    expect(call).toHaveBeenCalledExactlyOnceWith({ name: 'records.open', input, signal: expect.any(AbortSignal) },
      { context: { principal: 'alice', ownerOnly: 'credential-for-alice' } });
  });

  it('returns distinct safe failures and the recorded incident reference at each step', async () => {
    const reference = 'ERR-0011-2233-4455-6677';
    const record = vi.fn((_incident: { error: unknown; step: string; operation: string }) => ({ errorId: reference }));
    const { handler, call, resolveContext } = fixture({ reporter: { record } });
    const request = () => rpc({ method: 'tools/call', id: 1, params: { name: 'records.open', arguments: { id: 'record-1' } } },
      { 'x-fixture-principal': 'alice' });
    const resolverError = new Error('private resolver diagnostics');
    resolveContext.mockImplementationOnce(() => { throw resolverError; });
    const unresolved = await handler(request());
    expect([unresolved.status, await unresolved.text()]).toEqual([500,
      `The tool server could not check who is making this request. Try again. (error ${reference})`]);
    expect(call).not.toHaveBeenCalled();

    const callError = new Error('private surface diagnostics');
    call.mockRejectedValueOnce(callError);
    const failed = await handler(request());
    expect(await failed.json()).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32603,
      message: `The tool could not run this command. Try again. (error ${reference})`, data: { errorId: reference } } });

    const transportError = new Error('private transport diagnostics');
    const dispatch = vi.spyOn(WebStandardStreamableHTTPServerTransport.prototype, 'handleRequest').mockRejectedValueOnce(transportError);
    try {
      const response = await handler(request());
      expect([response.status, await response.text()]).toEqual([500,
        `The tool server could not handle this connection. Try again. (error ${reference})`]);
    } finally {
      dispatch.mockRestore();
    }
    expect(record.mock.calls.map(([incident]) => incident)).toEqual([
      { error: resolverError, step: 'Resolve MCP HTTP caller', operation: 'mcp.http.context' },
      { error: callError, step: 'Run MCP HTTP command', operation: 'mcp.http.call' },
      { error: transportError, step: 'Handle MCP HTTP connection', operation: 'mcp.http.transport' },
    ]);
  });

  it('keeps a usable error reference if no host reporter is configured', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { handler, resolveContext } = fixture();
      resolveContext.mockImplementationOnce(() => { throw new Error('private resolver diagnostics'); });
      const response = await handler(rpc({ method: 'initialize', id: 1 }));
      const message = await response.text();
      const reference = message.match(/ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}/)?.[0];
      expect(response.status).toBe(500);
      expect(reference).toBeDefined();
      expect(reference).not.toBe('ERR-0000-0000-0000-0000');
      expect(warn.mock.calls.flat().join(' ')).toContain(reference);
      expect(warn.mock.calls.flat().join(' ')).not.toContain('private resolver diagnostics');
    } finally {
      warn.mockRestore();
    }
  });

  it.each(['GET', 'DELETE'])('rejects %s without creating a session or resolving context', async method => {
    const { handler, resolveContext, call } = fixture();
    const response = await handler(new Request(ENDPOINT, { method }));
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
    expect(resolveContext).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it('returns a host authentication challenge before accepting a command', async () => {
    const { handler, call, resolveContext } = fixture();
    const response = await handler(rpc({ method: 'tools/call', id: 1, params: { name: 'records.open', arguments: { id: 'record-1' } } }));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
    expect(await response.text()).toBe('Authenticate first.');
    expect(resolveContext).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
  });
});

it('mounts the Fetch handler on a native Node server and forwards request and response data', async () => {
  const { handler, call } = fixture();
  const server = createServer(createNodeMcpHttpHandler(handler));
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Expected a TCP listener');
    const url = `http://127.0.0.1:${address.port}/mcp`;
    const send = async (request: Request) => fetch(url, { method: request.method, headers: request.headers, body: await request.text() });
    const denied = await send(post('{}'));
    expect([denied.status, denied.headers.get('www-authenticate'), await denied.text()])
      .toEqual([401, 'Bearer', 'Authenticate first.']);
    const response = await send(rpc({ method: 'tools/call', id: 7, params: {
      name: 'records.open', arguments: { id: 'record-1' },
    } }, { 'x-fixture-principal': 'alice' }));
    expect([response.status, response.headers.get('cache-control'), await response.json()]).toEqual([
      200, 'no-store', { jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text: 'record opened' }] } },
    ]);
    expect(call).toHaveBeenCalledExactlyOnceWith(
      { name: 'records.open', input: { id: 'record-1' }, signal: expect.any(AbortSignal) },
      { context: { principal: 'alice', ownerOnly: 'credential-for-alice' } },
    );
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it('bridges a native Node request and preserves the response headers without owning a listener', async () => {
  const req = new IncomingMessage(new Socket());
  req.method = 'POST';
  req.url = '/api/mcp?workspace=sample';
  req.headers = { host: 'fixture.test', 'content-type': 'application/json' };
  req.push(Buffer.from('{"jsonrpc":"2.0"}'));
  req.push(null);
  const res = new ServerResponse(req);
  const handle = vi.fn(async (request: Request) => {
    expect([request.method, request.url, request.headers.get('content-type'), await request.json()])
      .toEqual(['POST', 'http://fixture.test/api/mcp?workspace=sample', 'application/json', { jsonrpc: '2.0' }]);
    const headers = new Headers();
    headers.append('Set-Cookie', 'first=1');
    headers.append('Set-Cookie', 'second=2');
    return new Response(null, { status: 204, headers });
  });
  await createNodeMcpHttpHandler(handle)(req, res);
  expect(handle).toHaveBeenCalledTimes(1);
  expect(res.statusCode).toBe(204);
  expect(res.getHeader('set-cookie')).toEqual(['first=1', 'second=2']);
  expect(res.writableEnded).toBe(true);
});

it('reports a native Node listener failure and returns a safe 500 with the same reference', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const server = createServer(createNodeMcpHttpHandler(() => { throw new Error('private Node handler diagnostics'); }));
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Expected a TCP listener');
    const response = await fetch(`http://127.0.0.1:${address.port}/mcp`);
    const message = await response.text();
    const reference = message.match(/ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}/u)?.[0];
    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(reference).toEqual(expect.any(String));
    expect(message).toBe(`The tool server could not handle this connection. (error ${reference})`);
    expect(warn.mock.calls).toEqual([[`[mcp] Handle MCP Node HTTP connection (error ${reference})`]]);
  } finally {
    warn.mockRestore();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it('records native Node failures through the supplied reporter', async () => {
  const req = new IncomingMessage(new Socket());
  const res = new ServerResponse(req);
  const end = vi.spyOn(res, 'end');
  const error = new Error('private Node handler diagnostics');
  const errorId = 'ERR-0011-2233-4455-6677';
  const record = vi.fn((_incident: { error: unknown; step: string; operation: string }) => ({ errorId }));
  const listener = createNodeMcpHttpHandler(() => { throw error; }, { reporter: { record } });
  await listener(req, res);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record.mock.calls[0]?.[0]).toEqual({
    error, step: 'Handle MCP Node HTTP connection', operation: 'mcp.http.node',
  });
  expect(res.statusCode).toBe(500);
  expect(end).toHaveBeenCalledExactlyOnceWith(`The tool server could not handle this connection. (error ${errorId})`);
});

it('does not record or log an actual client abort after the response is destroyed', async () => {
  const req = new IncomingMessage(new Socket());
  const res = new ServerResponse(req);
  const handler = vi.fn((request: Request) => {
    res.destroy();
    res.emit('close');
    request.signal.throwIfAborted();
    return new Response();
  });
  const record = vi.fn(() => ({ errorId: 'ERR-0011-2233-4455-6677' }));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    await createNodeMcpHttpHandler(handler, { reporter: { record } })(req, res);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(res.destroyed).toBe(true);
    expect(res.headersSent).toBe(false);
    expect(record).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

it('records a real handler error raised after a client disconnect without writing to the response', async () => {
  const req = new IncomingMessage(new Socket());
  const res = new ServerResponse(req);
  const end = vi.spyOn(res, 'end');
  const error = new Error('private handler bug');
  const record = vi.fn(() => ({ errorId: 'ERR-0011-2233-4455-6677' }));
  const listener = createNodeMcpHttpHandler(async request => {
    await new Promise<void>(resolve => request.signal.addEventListener('abort', () => resolve(), { once: true }));
    throw error;
  }, { reporter: { record } });
  const handling = listener(req, res);
  res.destroy();
  res.emit('close');
  await handling;
  expect(record).toHaveBeenCalledExactlyOnceWith({
    error, step: 'Handle MCP Node HTTP connection', operation: 'mcp.http.node',
  });
  expect(res.headersSent).toBe(false);
  expect(end).not.toHaveBeenCalled();
});

it('pages a large reply through the same four tools, only for its authenticated caller and run', async () => {
  const payload = 'x'.repeat(64 * 1024);
  const dispatch = vi.fn(() => payload);
  const surface = createCommandSurface({
    commands: [{ id: 'records.large', description: 'Read a large record.', input: { type: 'object' }, readOnly: true }],
    dispatch, resultScope: (context: Context & { runId: string }) => JSON.stringify([context.principal, context.runId]),
  });
  const handler = createMcpHttpHandler(surface, { resolveContext: request => {
    const principal = request.headers.get('x-fixture-principal');
    return principal === null ? new Response(null, { status: 401 })
      : { principal, ownerOnly: 'fixture', runId: request.headers.get('x-fixture-run') ?? 'first' };
  } });
  const send = (method: string, params: Record<string, unknown>, principal: string, runId = 'first') =>
    handler(rpc({ method, id: 1, params }, { 'x-fixture-principal': principal, 'x-fixture-run': runId }));
  const listed = await (await send('tools/list', {}, 'alice')).json();
  expect(listed.result.tools.map(({ name }: { name: string }) => name)).toEqual(Object.values(META_TOOLS));
  const read = async (toolId: string, input: Record<string, unknown>, principal = 'alice', runId = 'first') => {
    const response = await send('tools/call', { name: META_TOOLS.executeReadonly, arguments: { toolId, input } }, principal, runId);
    return (await response.json()).result;
  };
  const large = await read('records.large', {});
  const pointer = large.content[0].text.match(/"resultId":"([^"]+)"/u);
  expect(large.content[0].text.length).toBeLessThan(1_000);
  expect(pointer?.[1]).toBeDefined();
  const resultId = pointer![1];
  expect(await read('read_tool_result', { resultId }, 'bob')).toMatchObject({ isError: true });
  expect(await read('read_tool_result', { resultId }, 'alice', 'second')).toMatchObject({ isError: true });
  const denied = await handler(rpc({ method: 'tools/call', id: 2, params: {
    name: META_TOOLS.executeReadonly, arguments: { toolId: 'read_tool_result', input: { resultId } },
  } }));
  expect(denied.status).toBe(401);
  let reconstructed = '';
  let nextOffset: number | null = 0;
  while (nextOffset !== null && reconstructed.length <= payload.length) {
    const page = await read('read_tool_result', { resultId, offset: nextOffset, limit: 8000 });
    const text: string = page.content[0].text;
    const newline = text.indexOf('\n');
    const cursor = JSON.parse(text.slice(0, newline));
    expect(cursor).toMatchObject({ resultId, offset: nextOffset, totalChars: payload.length });
    expect(cursor.nextOffset === null || cursor.nextOffset > nextOffset).toBe(true);
    nextOffset = cursor.nextOffset;
    reconstructed += text.slice(newline + 1);
  }
  expect(reconstructed).toBe(payload);
  expect(nextOffset).toBeNull();
  expect(dispatch).toHaveBeenCalledTimes(1);
});
