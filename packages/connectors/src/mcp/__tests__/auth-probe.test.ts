import { describe, expect, it, vi } from 'vitest';
import { probeConnectorAuth, type ProbeConnectorAuthInput } from '../auth-probe.js';

const url = 'https://mcp.example/sse?token=hidden';
const json = { 'content-type': 'application/json' };
const answer = (body: ConstructorParameters<typeof Response>[0], init: ResponseInit = { headers: json }) => async () => new Response(body, init);

function probe(fetchFn: () => Promise<Response>, overrides: Partial<ProbeConnectorAuthInput> = {}) {
  const assertSafeUrl = vi.fn(({ raw }: { raw: string }) => new URL(raw));
  const discoverResourceMetadata = vi.fn<ProbeConnectorAuthInput['discoverResourceMetadata']>(async () => null);
  const result = probeConnectorAuth({
    url, http: { fetchFn, guard: { assertSafeUrl } } as unknown as ProbeConnectorAuthInput['http'],
    discoverResourceMetadata, approvedPlainHttp: false, ...overrides,
  });
  return { result, assertSafeUrl, discoverResourceMetadata };
}

describe('probeConnectorAuth', () => {
  it('stops reading an event stream at its initialize result, as a server without sign-in', async () => {
    const reply = JSON.stringify({ jsonrpc: '2.0', id: 1, result: {
      protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'docs', version: '1' } } });
    // The body never ends; reading it would hang the check, so the probe must stop at the result.
    const endless = new ReadableStream<Uint8Array>({
      start: controller => controller.enqueue(new TextEncoder().encode(`data: ${reply}\n\n`)),
      pull: () => new Promise(() => undefined),
    });
    const { result, discoverResourceMetadata } = probe(answer(endless, { headers: { 'content-type': 'text/event-stream' } }));
    await expect(result).resolves.toBe('none');
    expect(discoverResourceMetadata).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid JSON', '{', 'invalid JSON'],
    ['a JSON-RPC error', JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'no access' } }), 'JSON-RPC error -32000: no access'],
    ['another MCP message', JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }), 'not an MCP initialize result'],
    ['a bare value', '7', 'not an MCP message'],
    ['an oversized answer', JSON.stringify('x'.repeat(65 * 1024)), 'larger than 64 KB'],
  ])('says why %s is not an MCP server, without the query string', async (_name, body, reason) => {
    const { result } = probe(answer(body));
    const error = await result.then(() => undefined, (cause: Error & { code?: string }) => cause);
    expect(error?.code).toBe('CONNECTOR_CHECK_FAILED');
    expect(error?.message).toContain(reason);
    expect(error?.message).toContain('https://mcp.example/sse ');
    expect(error?.message).not.toContain('hidden');
  });

  it('reports an answer that breaks off while it is read', async () => {
    const broken = new ReadableStream<Uint8Array>({ start: controller => controller.error(new Error('socket closed')) });
    await expect(probe(answer(broken)).result).rejects.toMatchObject({
      code: 'CONNECTOR_CHECK_FAILED', message: expect.stringContaining('could not be read: socket closed'),
    });
  });

  it('never follows a redirect, whose target the URL guard has not seen', async () => {
    const { result, discoverResourceMetadata } = probe(answer(null, { status: 302, headers: { location: 'https://10.0.0.1/' } }));
    await expect(result).rejects.toMatchObject({ code: 'CONNECTOR_CHECK_FAILED', message: expect.stringContaining('redirect') });
    expect(discoverResourceMetadata).not.toHaveBeenCalled();
  });

  it('asks for sign-in when a refusing server publishes OAuth metadata without a bearer challenge', async () => {
    const discoverResourceMetadata = vi.fn(async () => ({ resource: url }));
    await expect(probe(answer(null, { status: 403 }), { discoverResourceMetadata }).result).resolves.toBe('oauth');
  });

  it('does not look for metadata behind an ordinary web page', async () => {
    const { result, discoverResourceMetadata } = probe(answer('<html>', { headers: { 'content-type': 'text/html' } }));
    await expect(result).rejects.toMatchObject({ code: 'CONNECTOR_CHECK_FAILED' });
    expect(discoverResourceMetadata).not.toHaveBeenCalled();
  });

  it('passes on a metadata address the guard refuses', async () => {
    const refused = Object.assign(new Error('refused'), { code: 'OAUTH_UNSAFE_ENDPOINT' });
    await expect(probe(answer(null, { status: 401 }), { discoverResourceMetadata: async () => { throw refused; } }).result).rejects.toBe(refused);
  });

  it('refuses sign-in over plain http, where a token would travel unprotected', async () => {
    const challenge = answer(null, { status: 401, headers: { 'www-authenticate': 'Bearer' } });
    const { result, assertSafeUrl } = probe(challenge, { url: 'http://lan.example/mcp', approvedPlainHttp: true });
    await expect(result).rejects.toMatchObject({ code: 'CONNECTOR_CHECK_FAILED', message: expect.stringContaining('plain http') });
    // The host's LAN policy approved this address, so the https-only guard is not asked again.
    expect(assertSafeUrl).not.toHaveBeenCalled();
  });

  it('reports a failure that is not an Error', async () => {
    await expect(probe(async () => { throw 'offline'; }).result).rejects.toMatchObject({
      code: 'CONNECTOR_UNREACHABLE', message: 'could not reach the server at https://mcp.example/sse: offline',
    });
  });
});
