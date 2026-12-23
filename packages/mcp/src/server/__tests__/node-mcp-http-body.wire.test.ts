import { once } from 'node:events';
import { createServer, request as sendHttp } from 'node:http';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { createNodeMcpHttpHandler, type McpHttpBodyRejection } from '../adapters/mcp-http-handler.js';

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
      const init: RequestInit & { duplex: 'half' } = {
        method: 'POST', body, duplex: 'half', signal: AbortSignal.timeout(7_500),
      };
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
      async start(controller) {
        controller.enqueue(Buffer.from('["é"]     '));
        // Leave a later chunk in flight after the listener detects the oversized body.
        await new Promise(resolve => setTimeout(resolve, 100));
        controller.enqueue(Buffer.from(' '));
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
}, 35_000);

it('aborts the replayed request on disconnect after garbage collection', async () => {
  setFlagsFromString('--expose_gc');
  const collect = runInNewContext('gc') as () => void;
  setFlagsFromString('--no-expose_gc');

  const started = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const timeout = AbortSignal.timeout(3_000);
  const server = createServer(createNodeMcpHttpHandler(async request => {
    request.signal.addEventListener('abort', () => aborted.resolve(), { once: true });
    started.resolve();
    await Promise.race([aborted.promise, once(timeout, 'abort')]);
    return new Response();
  }, { bodyLimit: 8 }));
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener.');
    const client = sendHttp({ hostname: '127.0.0.1', port: address.port, method: 'POST' });
    client.on('error', () => {});
    client.end('{}');
    await started.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    collect();
    client.destroy();
    const result = await Promise.race([aborted.promise.then(() => 'disconnected'), once(timeout, 'abort').then(() => 'timeout')]);
    expect(result).toBe('disconnected');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
