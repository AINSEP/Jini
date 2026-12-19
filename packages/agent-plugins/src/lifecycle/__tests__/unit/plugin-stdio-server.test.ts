import { PassThrough, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { afterEach, expect, test } from 'vitest';
import { PluginStdioServerError, servePluginStdio, type PluginStdioTool } from '../../plugin-stdio-server.js';

const serverInfo = { name: 'example-plugin', version: '1.2.3' };
const description = 'Echo the supplied arguments.';
const inputSchema = { type: 'object' };
const echo: PluginStdioTool = { description, inputSchema, run: args => args };
const sessions: (ReturnType<typeof servePluginStdio> & { lines: ReturnType<typeof createInterface> })[] = [];

function setup(tools: Record<string, PluginStdioTool> = { echo }, onClose?: () => void | Promise<void>, output?: Writable, legacyErrors = false) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const received: unknown[] = [];
  const lines = createInterface({ input: stdout });
  const cursor = lines[Symbol.asyncIterator]();
  lines.on('line', line => { received.push(JSON.parse(line)); });
  const server = servePluginStdio({ tools, serverInfo }, { stdin, legacyErrors, stdout: output ?? stdout, ...(onClose && { onClose }) });
  const session = {
    ...server, stdin, received, lines,
    send: (value: object) => stdin.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n'),
    request: (id: string | number, method: string, params?: object) =>
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'),
    next: async () => JSON.parse((await cursor.next()).value as string),
  };
  sessions.push(session);
  return session;
}

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    session.close();
    session.lines.close();
    await Promise.allSettled([session.done]);
  }
});

const response = (id: string | number | null, value: object) => ({ jsonrpc: '2.0', id, ...value });
const success = (id: string | number, result: object) => response(id, { result });
const rpcError = (id: string | number | null, code: number, name: string, message: string) =>
  response(id, { error: { code, message, data: { code: name } } });
const failedTool = (id: string | number, code: string, text: string) =>
  success(id, { isError: true, content: [{ type: 'text', text }], structuredContent: { code } });

test('frames split UTF-8 and CRLF, ignores notifications and dispatches initialize, ping, list and call', async () => {
  const session = setup();
  const frame = Buffer.from(JSON.stringify({
    jsonrpc: '2.0', id: 'é', method: 'initialize', params: { protocolVersion: '2025-03-26' },
  }) + '\r\n');
  const split = frame.indexOf(0xc3) + 1;
  session.stdin.write(frame.subarray(0, split));
  session.stdin.write(frame.subarray(split, -1));
  session.stdin.write(frame.subarray(-1));
  session.send({ method: 'notifications/initialized' });
  session.request(0, 'ping');
  session.request(1, 'tools/list');
  session.request(2, 'tools/call', { name: 'echo' });
  expect(await session.next()).toEqual(success('é', { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo }));
  expect(await session.next()).toEqual(success(0, {}));
  expect(await session.next()).toEqual(success(1, { tools: [{ name: 'echo', description, inputSchema }] }));
  expect(await session.next()).toEqual(success(2, { content: [{ type: 'text', text: '{}' }], structuredContent: {} }));
});

test('supports structured-only and custom summaries without publishing the renderer', async () => {
  const session = setup({
    quiet: { ...echo, renderText: () => null },
    summary: { ...echo, renderText: () => 'Done.' },
  });
  session.request(1, 'tools/list');
  session.request(2, 'tools/call', { name: 'quiet', arguments: { payload: 'private' } });
  session.request(3, 'tools/call', { name: 'summary', arguments: { size: 2 } });
  expect(await session.next()).toEqual(success(1, {
    tools: [{ name: 'quiet', description, inputSchema }, { name: 'summary', description, inputSchema }],
  }));
  expect(await session.next()).toEqual(success(2, { content: [], structuredContent: { payload: 'private' } }));
  expect(await session.next()).toEqual(success(3, { content: [{ type: 'text', text: 'Done.' }], structuredContent: { size: 2 } }));
});

test('returns typed wire errors and accepts subsequent requests after bad input', async () => {
  const session = setup();
  session.stdin.write('{\nnull\n');
  session.send({ id: {}, method: 'ping' });
  session.request(1, 'initialize');
  session.request(2, 'unregistered');
  session.request(3, 'tools/call', { name: 'constructor' });
  session.request(4, 'tools/call', { name: 'echo', arguments: [] });
  session.request(5, 'ping');
  expect(await session.next()).toEqual(rpcError(null, -32700, 'PARSE_ERROR', 'The plugin request line is not valid JSON.'));
  expect(await session.next()).toEqual(rpcError(null, -32600, 'INVALID_REQUEST', 'Expected a JSON-RPC 2.0 request with a method string.'));
  expect(await session.next()).toEqual(rpcError(null, -32600, 'INVALID_REQUEST', 'The request ID must be a string or a finite number.'));
  expect(await session.next()).toEqual(rpcError(1, -32602, 'INVALID_PARAMS', 'initialize requires a protocolVersion string.'));
  expect(await session.next()).toEqual(rpcError(2, -32601, 'METHOD_NOT_FOUND', 'Unknown plugin RPC method "unregistered".'));
  expect(await session.next()).toEqual(rpcError(3, -32601, 'TOOL_NOT_FOUND', 'Unknown plugin tool "constructor".'));
  expect(await session.next()).toEqual(rpcError(4, -32602, 'INVALID_PARAMS', 'tools/call requires a tool name and an optional arguments object.'));
  expect(await session.next()).toEqual(success(5, {}));
});

test('maps sync and async handler failures and cyclic output to typed tool errors', async () => {
  const cyclic: { self?: object } = {};
  cyclic.self = cyclic;
  const session = setup({
    broken: { ...echo, run: () => { throw new Error('The tool rejected the input.'); } },
    rejected: { ...echo, run: () => Promise.reject('failure') },
    cyclic: { ...echo, run: () => cyclic, renderText: () => null },
  });
  session.request(1, 'tools/call', { name: 'broken' });
  expect(await session.next()).toEqual(failedTool(1, 'TOOL_EXECUTION_FAILED', 'The tool rejected the input.'));
  session.request(2, 'tools/call', { name: 'rejected' });
  expect(await session.next()).toEqual(failedTool(2, 'TOOL_EXECUTION_FAILED', 'The handler threw a non-Error value.'));
  session.request(3, 'tools/call', { name: 'cyclic' });
  expect(await session.next()).toEqual(failedTool(3, 'TOOL_RESULT_ENCODING_FAILED', 'The plugin tool result could not be encoded as JSON.'));
});

test('keeps concurrent requests independent and preserves the original controller on duplicate IDs', async () => {
  const session = setup({
    hold: { ...echo, run: (_, signal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('The tool was cancelled.')), { once: true });
    }) },
    echo,
  });
  session.request('held', 'tools/call', { name: 'hold' });
  session.request('held', 'tools/call', { name: 'echo' });
  session.request(2, 'ping');
  session.send({ method: 'notifications/cancelled', params: { requestId: 'missing' } });
  session.send({ method: 'notifications/cancelled', params: { requestId: 'held' } });
  expect(await session.next()).toEqual(rpcError('held', -32600, 'INVALID_REQUEST', 'The request ID already has an active plugin tool call.'));
  expect(await session.next()).toEqual(success(2, {}));
  expect(await session.next()).toEqual(failedTool('held', 'TOOL_EXECUTION_FAILED', 'The tool was cancelled.'));
  session.request('held', 'ping');
  expect(await session.next()).toEqual(success('held', {}));
});

test.each(['close', 'EOF'])('aborts outstanding tools and awaits one cleanup hook on %s', async mode => {
  const events: string[] = [];
  let finishCleanup!: () => void;
  const cleanup = new Promise<void>(resolve => { finishCleanup = resolve; });
  const session = setup({
    hold: { ...echo, run: (_, signal) => new Promise(resolve => {
      signal.addEventListener('abort', () => { events.push('aborted'); resolve({ late: true }); }, { once: true });
    }) },
  }, async () => { events.push('cleanup'); await cleanup; events.push('cleaned'); });
  session.request(1, 'tools/call', { name: 'hold' });
  session.request(2, 'ping');
  expect(await session.next()).toEqual(success(2, {}));
  if (mode === 'EOF') session.stdin.end();
  else session.close();
  await new Promise<void>(resolve => setImmediate(resolve));
  const beforeCleanupFinished = [...events];
  finishCleanup();
  expect(beforeCleanupFinished).toEqual(['aborted', 'cleanup']);
  await session.done;
  session.close();
  expect(events).toEqual(['aborted', 'cleanup', 'cleaned']);
  expect(session.received).toEqual([success(2, {})]);
});

test('reports a shutdown hook failure with a specific typed error', async () => {
  const cause = new Error('Cleanup failed.');
  const session = setup({ echo }, () => { throw cause; });
  const expected = expect(session.done).rejects.toMatchObject({
    name: PluginStdioServerError.name, code: 'SHUTDOWN_FAILED', message: 'The plugin shutdown hook failed.', cause,
  });
  session.close();
  await expected;
});

test('reports a real input stream failure', async () => {
  const session = setup();
  const cause = new Error('Read failed.');
  const expected = expect(session.done).rejects.toMatchObject({
    code: 'STDIN_FAILED', message: 'Reading plugin requests from stdin failed.', cause,
  });
  session.stdin.destroy(cause);
  await expected;
});

test('reports a real output stream failure', async () => {
  const cause = new Error('Write failed.');
  const output = new Writable({ write(_chunk, _encoding, callback) { callback(cause); } });
  const session = setup({ echo }, undefined, output);
  const expected = expect(session.done).rejects.toMatchObject({
    code: 'STDOUT_FAILED', message: 'Writing plugin responses to stdout failed.', cause,
  });
  session.request(1, 'ping');
  await expected;
});

test('keeps queued output attached through EOF and reports a late write failure', async () => {
  const cause = new Error('The output disconnected after EOF.');
  let finishWrite!: (error: Error) => void;
  const output = new Writable({ write(_chunk, _encoding, callback) { finishWrite = callback; } });
  const session = setup({ echo }, undefined, output);
  const expected = expect(session.done).rejects.toMatchObject({
    code: 'STDOUT_FAILED', message: 'Writing plugin responses to stdout failed.', cause,
  });
  session.stdin.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  await new Promise<void>(resolve => setImmediate(resolve));
  finishWrite(cause);
  await expected;
});

test('opts into the exact legacy lookup and thrown-tool error frames', async () => {
  const session = setup({
    echo,
    broken: { ...echo, run: () => { throw new Error(''); } },
    rejected: { ...echo, run: () => Promise.reject('failure') },
  }, undefined, undefined, true);
  for (const [id, method, params] of [
    [1, 'unregistered', undefined],
    [2, 'tools/call', { name: 'missing' }],
  ] as const) {
    session.request(id, method, params);
    expect(await session.next()).toEqual(response(id, { error: { code: -32601, message: 'Unknown method or tool.' } }));
  }
  session.request(3, 'tools/call', { name: 'broken' });
  expect(await session.next()).toEqual(success(3, { isError: true, content: [{ type: 'text', text: '' }] }));
  session.request(4, 'tools/call', { name: 'rejected' });
  expect(await session.next()).toEqual(success(4, { isError: true, content: [{ type: 'text', text: 'The request failed.' }] }));
  session.request(5, 'tools/call', { name: 'echo' });
  expect(await session.next()).toEqual(success(5, { content: [{ type: 'text', text: '{}' }], structuredContent: {} }));
});
