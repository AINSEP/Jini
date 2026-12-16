import { spawn } from 'node:child_process';
import { stat, chmod } from 'node:fs/promises';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { startMcpHttpToolServer } from '@jini-ai/mcp';
import { publishDoor, discoverDoor, doorRegistryPath } from '@jini-ai/sidecar';
import { expect, it, vi } from 'vitest';
import { createDoorChannel, fromChatTransport, mountAgentDoor } from '../index.js';
import { serveDoorChat } from '../browser.js';

const ports = { startMcpHttpToolServer, publishDoor };
const appId = crypto.randomUUID();
const registry = doorRegistryPath({ appId });
const rpc = (name: string, args = {}) => ({
  jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
});

async function post(name: string, args = {}, extra = {}) {
  const { url, token } = await discoverDoor({ appId });
  return fetch(url, { method: 'POST', headers: {
    'content-type': 'application/json', accept: 'application/json, text/event-stream',
    authorization: 'Bearer ' + token, ...extra,
  }, body: JSON.stringify(rpc(name, args)) });
}

it('defaults off in production, rotates the private credential and protects a replacement launch', async () => {
  const disabled = await mountAgentDoor({ ...ports, appId, dev: false });
  await expect(stat(registry)).rejects.toMatchObject({ code: 'ENOENT' });
  await disabled.close();
  const first = await mountAgentDoor({ ...ports, appId, dev: true });
  const old = await discoverDoor({ appId });
  const next = await mountAgentDoor({ ...ports, appId, dev: true });
  try {
    await first.close();
    const current = await discoverDoor({ appId });
    expect(current.token).not.toBe(old.token);
    expect((await post('chat.list', {}, { authorization: 'Bearer ' + old.token })).status).toBe(403);
    expect((await post('chat.list', {}, { origin: 'https://example.org' })).status).toBe(403);
    const status = await new Promise(resolve => {
      request(current.url, { headers: { host: 'example.org', authorization: 'Bearer ' + current.token } },
        response => { response.resume(); resolve(response.statusCode); }).end();
    });
    expect(status).toBe(403);
    if (process.getuid) {
      expect((await stat(registry)).mode & 0o777).toBe(0o600);
      await chmod(registry, 0o644);
      await expect(discoverDoor({ appId })).rejects.toThrow('permissions');
    }
  } finally { await first.close(); await next.close(); }
  await expect(stat(registry)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('runs the same logical turn over HTTP and the stdio executable through a renderer binding', async () => {
  const stopRun = vi.fn(async (_id: string) => {});
  const chat = fromChatTransport({
    async startRun(input, handlers) {
      handlers.onEvent({ kind: 'text', text: 'reply to ' + input.history.at(-1)?.content });
      return { runId: 'r' };
    },
    stopRun, fetchRunStatus: async () => null, reattachRun: async () => {},
  }, () => ({ conversationId: 'c' }));
  const target = createDoorChannel();
  const serving = serveDoorChat(target.binding, chat);
  const audit = vi.fn();
  const door = await mountAgentDoor({ ...ports, appId, dev: true, target, audit });
  const child = spawn(process.execPath, [createRequire(import.meta.url).resolve('@jini-ai/mcp/bin'), 'door', '--app', appId]);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function call(message: object) {
    child.stdin.write(JSON.stringify(message) + '\n');
    return JSON.parse((await lines.next()).value);
  }
  try {
    const init = await call({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {
      protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    } });
    expect(init.result.serverInfo.name).toBe('jini-agent-door');
    const sent = await (await post('chat.send', { text: 'private prompt' })).json();
    expect(JSON.parse(sent.result.content[0].text)).toEqual({ conversationId: 'c', runId: 'r' });
    const read = await call(rpc('chat.read', { runId: 'r' }));
    expect(JSON.parse(read.result.content[0].text)).toMatchObject({ text: 'reply to private prompt', done: false });
    expect(read).toEqual(await (await post('chat.read', { runId: 'r' })).json());
    expect(JSON.parse((await call(rpc('chat.list'))).result.content[0].text)[0].conversationId).toBe('c');
    await call(rpc('chat.stop', { runId: 'r' }));
    expect(stopRun).toHaveBeenCalledWith('r');
    expect(audit).toHaveBeenCalledTimes(5);
    expect(JSON.stringify(audit.mock.calls)).not.toContain('private prompt');
  } finally { child.kill(); await door.close(); await serving; }
}, 15000);
