import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { expect, test } from 'vitest';
import { servePluginStdio } from '../plugin-stdio.js';

test('serves a plugin tool with real MCP stdio framing and closes its resources', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const lines = createInterface({ input: stdout })[Symbol.asyncIterator]();
  let closed = false;
  let started!: () => void;
  let aborted!: (reason: unknown) => void;
  const startedCall = new Promise<void>(resolve => { started = resolve; });
  const abortedCall = new Promise<unknown>(resolve => { aborted = resolve; });
  const running = servePluginStdio({
    serverInfo: { name: 'fixture-plugin', version: '1.0.0' },
    tools: {
      echo: {
        description: 'Echo an input value.',
        inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
        run: ({ value }) => ({ value }),
      },
      wait: {
        inputSchema: { type: 'object' },
        run: (_args, signal) => new Promise(resolve => {
          signal.addEventListener('abort', () => {
            aborted(signal.reason);
            resolve({ cancelled: true });
          }, { once: true });
          started();
        }),
      },
    },
  }, { stdin, stdout, onClose: () => { closed = true; } });

  function send(request: Record<string, unknown>) {
    stdin.write(JSON.stringify({ jsonrpc: '2.0', ...request }) + '\n');
  }
  async function receive() {
    const line = await lines.next();
    return JSON.parse(String(line.value));
  }
  try {
    send({ id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture-client', version: '1.0.0' },
    } });
    expect(await receive()).toMatchObject({ id: 1, result: { serverInfo: { name: 'fixture-plugin', version: '1.0.0' } } });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    expect(await receive()).toMatchObject({ id: 2, result: { tools: [{ name: 'echo', description: 'Echo an input value.' }, { name: 'wait', description: 'wait' }] } });
    send({ id: 3, method: 'tools/call', params: { name: 'echo', arguments: { value: 'hello' } } });
    expect(await receive()).toEqual({
      jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: '{"value":"hello"}' }], structuredContent: { value: 'hello' } },
    });
    send({ id: 4, method: 'tools/call', params: { name: 'echo', arguments: { value: {} } } });
    expect(await receive()).toMatchObject({ id: 4, result: { isError: true } });
    send({ id: 5, method: 'tools/call', params: { name: 'wait' } });
    await startedCall;
    send({ method: 'notifications/cancelled', params: { requestId: 5, reason: 'client cancelled' } });
    expect(await abortedCall).toBe('client cancelled');
  } finally {
    stdin.end();
    await running;
    stdout.end();
    await lines.return?.();
  }
  expect(closed).toBe(true);
});
