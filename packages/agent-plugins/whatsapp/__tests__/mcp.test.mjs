import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function stageDetachedPlugin(t) {
  const root = await mkdtemp(join(tmpdir(), 'channel-mcp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nodeModules = join(root, 'host', 'node_modules');
  const namespace = join(nodeModules, '@jini-ai');
  await mkdir(namespace, { recursive: true });
  const mcp = fileURLToPath(new URL('../../../mcp/', import.meta.url));
  await symlink(mcp, join(namespace, 'mcp'), 'junction');
  const directory = join(root, 'plugins', 'whatsapp');
  await cp(fileURLToPath(new URL('../', import.meta.url)), directory, {
    recursive: true,
    filter: path => !path.endsWith('__tests__'),
  });
  return { entry: join(directory, 'rpc.mjs'), moduleUrl: pathToFileURL(join(namespace, 'mcp', 'dist', 'index.js')).href };
}

async function openServer(t) {
  const { entry, moduleUrl } = await stageDetachedPlugin(t);
  const vault = JSON.stringify({
    phoneNumberId: '2468', accessToken: 'test-access-token-seeded',
    appSecret: 'a'.repeat(32), verifyToken: 'b'.repeat(32),
  });
  const child = spawn(process.execPath, [entry], {
    env: { JINI_WHATSAPP_CREDENTIAL: vault, JINI_PLUGIN_MCP_MODULE: moduleUrl },
  });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.stdin.on('error', () => {});
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  t.after(async () => {
    child.stdin.end();
    // Bound cleanup if a failed startup never begins reading stdin.
    const cleanup = setTimeout(() => child.kill(), 5000);
    const [status] = await closed.finally(() => clearTimeout(cleanup));
    assert.equal(status, 0, stderr);
    assert.ok(!stderr.includes(vault));
  });
  function send(payload) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
  }
  let id = 0;
  return {
    send,
    async call(method, params) {
      id += 1;
      send({ id, method, params });
      const { done, value } = await lines.next();
      assert.equal(done, false, stderr);
      const reply = JSON.parse(value);
      assert.equal(reply.id, id);
      assert.equal(reply.error, undefined);
      return reply.result;
    },
  };
}

test('MCP stdio publishes five tools, verifies a challenge and refuses an unapproved send', { timeout: 60_000 }, async (t) => {
  const server = await openServer(t);
  const initialized = await server.call('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'wire-test', version: '1.0.0' },
  });
  assert.deepEqual(initialized.serverInfo, { name: 'whatsapp', version: '1.0.0' });
  server.send({ method: 'notifications/initialized' });
  const { tools } = await server.call('tools/list');
  assert.deepEqual(tools.map(({ name, annotations }) => [name, annotations.readOnlyHint]), [
    ['channel_inspect', true], ['channel_webhook', true], ['channel_deliver', false],
    ['channel_attach', false], ['channel_audio', true],
  ]);
  const webhook = await server.call('tools/call', { name: 'channel_webhook', arguments: {
    request: { method: 'GET', query: '?hub.mode=subscribe&hub.challenge=42&hub.verify_token=' + 'b'.repeat(32) },
  } });
  assert.deepEqual(webhook.structuredContent, { status: 200, body: '42' });
  const write = await server.call('tools/call', { name: 'channel_deliver', arguments: {
    peer: { chatId: '15555550100', userId: '15555550100' }, text: 'example',
  } });
  assert.equal(write.isError, true);
});
