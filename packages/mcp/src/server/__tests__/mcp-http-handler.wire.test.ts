import { describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '../adapters/sdk-wire.js';
import { createMcpHttpHandler } from '../../index.js';

const ENDPOINT = 'https://fixture.test/mcp';
const PROTOCOL_VERSION = '2025-11-25';
const SCHEMA = { type: 'object' as const, properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false };

function post(body: string, headers?: HeadersInit): Request {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('accept', 'application/json, text/event-stream');
  requestHeaders.set('content-type', 'application/json');
  requestHeaders.set('mcp-protocol-version', PROTOCOL_VERSION);
  return new Request(ENDPOINT, { method: 'POST', headers: requestHeaders, body });
}

function rpc({ method, id, params }: { method: string; id: number; params?: Record<string, unknown> }, headers?: HeadersInit): Request {
  return post(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }), headers);
}

function fixture() {
  type Context = { principal: string; ownerOnly: string };
  const call = vi.fn(async (_request: { name: string; input?: unknown; signal?: AbortSignal }, _options: { context: Context }): Promise<CallToolResult> =>
    ({ content: [{ type: 'text', text: 'record opened' }] }));
  const resolveContext = vi.fn((request: Request): Context | Response => {
    const principal = request.headers.get('x-fixture-principal');
    return principal === null ? new Response('Authenticate first.', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } })
      : { principal, ownerOnly: `credential-for-${principal}` };
  });
  const handler = createMcpHttpHandler({
    providerTools: [{ id: 'records.open', description: 'Open a record.', inputSchema: SCHEMA }], call,
  }, { resolveContext });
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
    expect(await initialized.json()).toMatchObject({ jsonrpc: '2.0', id: 1,
      result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} } } });

    const listed = await handler(rpc({ method: 'tools/list', id: 2 }, requestHeaders));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ jsonrpc: '2.0', id: 2, result: { tools: [
      { name: 'records.open', description: 'Open a record.', inputSchema: SCHEMA },
    ] } });
    expect(resolveContext).toHaveBeenCalledTimes(2);
    expect(call).not.toHaveBeenCalled();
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

  it('does not expose private exceptions from resolving context or calling the surface', async () => {
    const { handler, call, resolveContext } = fixture();
    const request = () => rpc({ method: 'tools/call', id: 1, params: { name: 'records.open', arguments: { id: 'record-1' } } },
      { 'x-fixture-principal': 'alice' });
    const message = 'The tool server could not complete this request. Try again.';
    resolveContext.mockImplementationOnce(() => { throw new Error('private resolver diagnostics'); });
    const unresolved = await handler(request());
    expect([unresolved.status, await unresolved.text()]).toEqual([500, message]);
    expect(call).not.toHaveBeenCalled();

    call.mockRejectedValueOnce(new Error('private surface diagnostics'));
    const failed = await handler(request());
    expect(await failed.json()).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32603, message } });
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
