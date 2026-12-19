import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { createMcpHttpHandler, createNodeMcpHttpHandler, type McpHttpBodyRejection } from '../../index.js';

const limit = 256 * 1024;
// The auth and declared-length rejections intentionally leave their upload unread.
// Do not pool those sockets for another request to the fixture.
const headers = { connection: 'close', accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
const list = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
const listed = { jsonrpc: '2.0', id: 1, result: { tools: [] } };
const invalid = { ok: false, code: 'invalid_input', message: 'Send a valid JSON request body.' };
const large = { ok: false, code: 'invalid_input', message: 'The request is too large.' };

it('keeps a 256 KiB host contract separate from a default mount on the same Node server', async () => {
  const call = vi.fn(() => ({ content: [] }));
  const surface = { providerTools: [], call };
  const resolveContext = (request: Request) => request.headers.get('authorization') === 'Bearer fixture'
    ? { principal: 'owner' } : new Response('Authenticate first.', { status: 401 });
  const rejectRequestBody = vi.fn(({ reason }: McpHttpBodyRejection) =>
    Response.json(reason === 'too_large' ? large : invalid, { status: 400 }));
  const custom = createNodeMcpHttpHandler(createMcpHttpHandler(surface, {
    resolveContext, maxRequestBodyBytes: limit, rejectRequestBody,
  }));
  const standard = createNodeMcpHttpHandler(createMcpHttpHandler(surface, { resolveContext }));
  const server = createServer((req, res) => (req.url === '/custom' ? custom : standard)(req, res));
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    const url = `http://127.0.0.1:${address.port}`;
    const send = async (path: string, body: string | ReadableStream<Uint8Array>) => {
      const init: RequestInit & { duplex: 'half' } = {
        method: 'POST', headers: { ...headers, authorization: 'Bearer fixture' }, body, duplex: 'half',
      };
      const response = await fetch(url + path, init);
      return [response.status, response.headers.get('cache-control'), await response.json()];
    };

    const denied = await fetch(url + '/custom', { method: 'POST', headers, body: '{' });
    expect([denied.status, await denied.text()]).toEqual([401, 'Authenticate first.']);
    expect(rejectRequestBody).not.toHaveBeenCalled();

    const atLimit = list.padEnd(limit);
    expect(await send('/custom', atLimit)).toEqual([200, 'no-store', listed]);
    expect(await send('/custom', atLimit + ' ')).toEqual([400, 'no-store', large]);
    expect(await send('/custom', '{')).toEqual([400, 'no-store', invalid]);
    // No Content-Length. The second byte of the final character crosses the limit.
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(' '.repeat(limit - 1)));
        controller.enqueue(new TextEncoder().encode('é'));
        controller.close();
      },
    });
    expect(await send('/custom', streamed)).toEqual([400, 'no-store', large]);
    expect(await send('/default', atLimit + ' ')).toEqual([200, 'no-store', listed]);
    expect(rejectRequestBody.mock.calls).toEqual([
      [{ reason: 'too_large', limitBytes: limit }], [{ reason: 'invalid_json' }], [{ reason: 'too_large', limitBytes: limit }],
    ]);
    expect(call).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      // Stop accepting connections first, then release any incomplete upload even on assertion failure.
      server.closeAllConnections();
    });
  }
});

it('reports a failed stream as a transport incident without invoking the host JSON rejection hook', async () => {
  const error = new SyntaxError('private stream failure');
  const reference = 'ERR-0011-2233-4455-6677';
  const record = vi.fn(() => ({ errorId: reference }));
  const rejectRequestBody = vi.fn(() => Response.json(invalid, { status: 400 }));
  const call = vi.fn(() => ({ content: [] }));
  const handler = createMcpHttpHandler({ providerTools: [], call }, {
    resolveContext: () => ({ principal: 'owner' }), reporter: { record }, rejectRequestBody,
  });
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST', headers, duplex: 'half',
    body: new ReadableStream<Uint8Array>({ start(controller) { controller.error(error); } }),
  };
  const response = await handler(new Request('https://fixture.test/mcp', init));
  expect([response.status, response.headers.get('cache-control'), await response.text()]).toEqual([
    500, 'no-store', `The tool server could not handle this connection. Try again. (error ${reference})`,
  ]);
  expect(record).toHaveBeenCalledExactlyOnceWith({ error, step: 'Handle MCP HTTP connection', operation: 'mcp.http.transport' });
  expect(rejectRequestBody).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
});

it('applies an opt-in Node listener limit and replays valid JSON to the mounted handler', async () => {
  const handled = vi.fn(async (request: Request) => Response.json(await request.json()));
  const rejectRequestBody = vi.fn((rejection: McpHttpBodyRejection) => Response.json(rejection, { status: 422 }));
  const listener = createNodeMcpHttpHandler(handled, { bodyLimit: 8, rejectRequestBody });
  const server = createServer(listener);
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener.');
    const url = `http://127.0.0.1:${address.port}/mcp`;
    const send = (body: string | ReadableStream<Uint8Array>) => {
      const init: RequestInit & { duplex: 'half' } = { method: 'POST', body, duplex: 'half' };
      return fetch(url, init);
    };
    const accepted = await send('["é"]  ');
    expect([accepted.status, await accepted.json()]).toEqual([200, ['é']]);
    const invalid = await send('{');
    expect([invalid.status, invalid.headers.get('cache-control'), await invalid.json()])
      .toEqual([422, 'no-store', { reason: 'invalid_json' }]);
    const declared = await send('["é"]   ');
    expect([declared.status, declared.headers.get('connection'), await declared.json()])
      .toEqual([422, 'close', { reason: 'too_large', limitBytes: 8 }]);
    const streamed = await send(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('["é"]'));
        controller.enqueue(Buffer.from('   '));
        controller.close();
      },
    }));
    expect([streamed.status, await streamed.json()]).toEqual([422, { reason: 'too_large', limitBytes: 8 }]);
    expect(handled).toHaveBeenCalledTimes(1);
    expect(rejectRequestBody.mock.calls).toEqual([
      [{ reason: 'invalid_json' }], [{ reason: 'too_large', limitBytes: 8 }], [{ reason: 'too_large', limitBytes: 8 }],
    ]);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
});
