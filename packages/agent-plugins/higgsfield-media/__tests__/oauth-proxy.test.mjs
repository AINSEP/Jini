import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const remote = 'https://mcp.higgsfield.ai/mcp';
const credential = 'fixture-oauth-token';

function json(response, id, result) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
}

async function startProxy(t, upstream) {
  const requests = [];
  const http = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    const entry = { method: request.method, headers: request.headers, body };
    requests.push(entry);
    upstream(entry, response);
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');

  // Route the fixed HTTPS endpoint to this test's HTTP peer while retaining Node's real fetch.
  const preload = `
    const fetch = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      if (url !== ${JSON.stringify(remote)}) throw new Error('Unexpected destination');
      return fetch('http://127.0.0.1:${http.address().port}/mcp', init);
    };
  `;
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), './server.mjs'], { cwd: root });
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr.on('data', (data) => { stderr += data; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(async () => {
    child.stdin.end();
    const [code] = await closed;
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
    assert.equal(stderr, '');
    assert.equal(code, 0);
  });

  let id = 0;
  async function rpc(method, params) {
    id += 1;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const { value } = await lines.next();
    const reply = JSON.parse(value);
    assert.equal(reply.id, id);
    assert.equal(reply.jsonrpc, '2.0');
    assert.equal(reply.error, undefined);
    return reply.result;
  }
  const call = (name, args) => rpc('tools/call', { name, arguments: args });
  return { call, requests, rpc };
}

test('stdio proxy discovers paginated tools and calls them via authenticated JSON and SSE', { timeout: 10_000 }, async (t) => {
  const descriptor = { name: 'generate_video', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } };
  const history = { name: 'job_status', inputSchema: { type: 'object' } };
  const proxy = await startProxy(t, ({ body, method }, response) => {
    if (method === 'DELETE') return response.writeHead(204).end();
    switch (body.method) {
      case 'initialize':
        response.setHeader('mcp-session-id', 'test-session');
        return json(response, body.id, { protocolVersion: '2025-03-26' });
      case 'notifications/initialized':
        return response.writeHead(202).end();
      case 'tools/list':
        return body.params.cursor === 'next'
          ? json(response, body.id, { tools: [history] })
          : json(response, body.id, { tools: [{ name: 1 }, descriptor], nextCursor: 'next' });
      case 'tools/call': {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: {"jsonrpc":"2.0","method":"notifications/message"}\r\n\r\n');
        const result = { content: [{ type: 'text', text: 'fixture-oauth-token' }], structuredContent: { jobId: 'job-1' } };
        // The peer leaves SSE open after the matching result, as Streamable HTTP allows.
        return response.write('data: ' + JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) + '\r\n\r\n');
      }
      default:
        return response.writeHead(400).end();
    }
  });

  const init = await proxy.rpc('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.deepEqual(init.capabilities, { tools: {} });
  const tools = await proxy.rpc('tools/list');
  assert.deepEqual(tools.tools.map(tool => tool.name), ['proxy_list', 'proxy_call']);

  const list = await proxy.call('proxy_list', { credential });
  assert.deepEqual(list.structuredContent, { value: [descriptor, history] });
  const args = { prompt: 'A day at the beach' };
  const call = await proxy.call('proxy_call', { credential, tool: 'generate_video', args });
  assert.deepEqual(call.structuredContent, {
    value: { content: [{ type: 'text', text: '[redacted]' }], structuredContent: { jobId: 'job-1' }, isError: false },
  });
  assert.deepEqual(JSON.parse(call.content[0].text), call.structuredContent);
  assert.deepEqual(proxy.requests.map(({ method, body }) => body?.method ?? method), [
    'initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'DELETE',
    'initialize', 'notifications/initialized', 'tools/call', 'DELETE',
  ]);
  for (const { headers, body } of proxy.requests) {
    assert.equal(headers.authorization, `Bearer ${credential}`);
    if (body?.method === 'initialize') {
      assert.equal(body.params.protocolVersion, '2025-06-18');
      continue;
    }
    assert.equal(headers['mcp-session-id'], 'test-session');
    assert.equal(headers['mcp-protocol-version'], '2025-03-26');
  }
  assert.deepEqual(proxy.requests[7].body.params, { name: 'generate_video', arguments: args });
});

test('stdio proxy requests browser sign-in for invalid or rejected credentials', { timeout: 10_000 }, async (t) => {
  const proxy = await startProxy(t, (_request, response) => response.writeHead(401).end(credential));
  const invalid = await proxy.call('proxy_list', { credential: ' contains spaces ' });
  assert.deepEqual(invalid.structuredContent, { signInRequired: true });
  assert.equal(proxy.requests.length, 0);
  const rejected = await proxy.call('proxy_list', { credential });
  assert.deepEqual(rejected.structuredContent, { signInRequired: true });
  assert.equal(JSON.stringify(rejected).includes(credential), false);
  assert.equal(proxy.requests.length, 1);
});
