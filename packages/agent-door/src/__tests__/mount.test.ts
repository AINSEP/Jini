import { spawn, execFile } from 'node:child_process';
import { stat, chmod, rename, symlink, unlink } from 'node:fs/promises';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { startMcpHttpToolServer } from '@jini-ai/mcp';
import { publishDoor, discoverDoor, doorRegistryPath } from '@jini-ai/sidecar';
import { afterEach, expect, it, vi } from 'vitest';
import { type Card, type DoorReply, createApprovalRegistry, createDoorChannel, fromChatTransport, mountAgentDoor } from '../index.js';
import { readWithApprovals } from '../read.js';
import { observeChatPanes, serveDoorChat } from '../browser.js';

const bin = createRequire(import.meta.url).resolve('@jini-ai/mcp/bin');
const ports = { startMcpHttpToolServer, publishDoor, env: { NODE_ENV: 'test' } };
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
      await expect(promisify(execFile)(process.execPath, [bin, 'door', '--app', appId])).rejects.toMatchObject({
        code: 1, stdout: '', stderr: 'Cannot discover a running door. Usage: jini-mcp door --app <id>\n',
      });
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
  const child = spawn(process.execPath, [bin, 'door', '--app', appId]);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function call(message: object) {
    child.stdin.write(JSON.stringify(message) + '\n');
    const line = await lines.next();
    if (line.done) throw new Error("Stdio closed before reply");
    return JSON.parse(line.value);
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
    child.stdin.end(JSON.stringify(rpc('chat.stop', { runId: 'r' })) + '\n');
    const stopped = await lines.next();
    expect(stopped.done).toBe(false);
    expect(JSON.parse(stopped.value!).result.isError).not.toBe(true);
    expect(stopRun).toHaveBeenCalledWith('r');
    expect(audit).toHaveBeenCalledTimes(5);
    expect(JSON.stringify(audit.mock.calls)).not.toContain('private prompt');
  } finally { child.kill(); await door.close(); await serving; }
}, 15000);

it.each([
  { dev: false, testProfile: true, env: '1', allowed: false },
  { dev: false, testProfile: false, env: '0', allowAgentSelfApproval: true, allowed: true },
  { dev: true, testProfile: true, env: '1', allowAgentSelfApproval: false, allowed: false },
  { dev: true, testProfile: false, env: '0', allowed: false },
  { dev: true, testProfile: true, env: '0', allowed: true },
  { dev: true, testProfile: false, env: '1', allowed: true },
])('enforces the isolated profile across both routes %j', async ({ dev, testProfile, env, allowAgentSelfApproval, allowed }) => {
  const auditResponse = vi.fn();
  const local = createApprovalRegistry('local', { auditResponse });
  const remote = createApprovalRegistry('remote', { auditResponse });
  const respond = vi.fn(() => true);
  local.register({ choices: ['yes'], humanOnly: true, runId: 'one' }, respond);
  remote.register({ choices: ['yes'], agentMayConfirm: false, runId: 'two' }, respond);
  local.register({ choices: ['yes'], runId: 'ordinary-local' }, respond);
  remote.register({ choices: ['yes'], runId: 'ordinary-remote' }, respond);
  const target = createDoorChannel();
  const serving = serveDoorChat(target.binding, observeChatPanes(), [remote]);
  const door = await mountAgentDoor({ ...ports, appId, enabled: true, dev, testProfile, target,
    ...(allowAgentSelfApproval !== undefined && { allowAgentSelfApproval }),
    approvals: [local], env: { JINI_AGENT_DOOR: '1', JINI_AGENT_DOOR_TEST_PROFILE: env }, audit: vi.fn() });
  async function invoke(name: string, input = {}) {
    const response = await (await post(name, input)).json();
    return JSON.parse(response.result.content[0].text);
  }
  try {
    const cards = await invoke('approvals.list');
    expect(cards.map(({ source, humanOnly }: Card) => ({ source, humanOnly }))).toEqual([
      { source: 'local', humanOnly: true }, { source: 'local', humanOnly: false },
      { source: 'remote', humanOnly: true }, { source: 'remote', humanOnly: false },
    ]);
    expect(await invoke('approvals.list', { runId: 'two' })).toEqual([cards[2]]);
    const refusal = {
      accepted: false,
      code: 'approval_self_response',
      message: 'The proposing agent cannot answer its own approval card unless the host enables allowAgentSelfApproval for testing.',
    };
    const localList = vi.spyOn(local, 'list');
    const remoteList = vi.spyOn(remote, 'list');
    expect(await invoke('approvals.answer', { id: 'unknown', decision: 'yes' }))
      .toEqual(allowed ? { accepted: false } : refusal);
    // A disabled reply must not ask either source whether the card exists.
    expect(localList).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(remoteList).toHaveBeenCalledTimes(allowed ? 1 : 0);
    for (const card of cards) {
      const input = { id: card.id, decision: 'yes' };
      const accepted = allowed || !card.humanOnly;
      expect(await invoke('approvals.answer', input)).toEqual(accepted ? { accepted: true } : refusal);
      expect(await invoke('approvals.answer', input)).toEqual(allowed ? { accepted: false } : refusal);
    }
    const acceptedCount = allowed ? 4 : 2;
    expect(respond).toHaveBeenCalledTimes(acceptedCount);
    expect(auditResponse.mock.calls).toEqual(Array.from({ length: acceptedCount }, () => [
      { approvalId: expect.any(String), respondedBy: 'agent', decision: 'yes' },
    ]));
  } finally { await door.close(); await serving; }
});

it('wakes a silent chat.read on a matching card without manufacturing terminal evidence', async () => {
  const registry = createApprovalRegistry('surface');
  const chat = fromChatTransport({
    startRun: async () => ({ runId: 'waiting' }), stopRun: async () => {},
    fetchRunStatus: async () => null, reattachRun: async () => {},
  }, () => ({ conversationId: 'c' }));
  const door = await mountAgentDoor({ ...ports, appId, dev: true, chat, approvals: [registry], audit: vi.fn() });
  try {
    const receipt = await chat.send({ text: 'hello' });
    const { cursor } = await chat.read(receipt);
    registry.register({ runId: 'other', choices: ['yes'] }, () => true);
    const read = vi.spyOn(chat, 'read');
    const waiting = post('chat.read', { runId: receipt.runId, cursor, waitMs: 10000 });
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    registry.register({ runId: 'waiting', choices: ['yes'] }, () => true);
    const response = await (await waiting).json();
    expect(JSON.parse(response.result.content[0].text)).toMatchObject({ cursor, pending: true, done: false });
  } finally { await door.close(); }
});

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  // Expected mounts for enabled omitted, false and true respectively.
  [false, 'production', undefined, [false, false, false]],
  [false, 'production', '1', [false, false, true]],
  [false, 'development', undefined, [false, false, false]],
  [false, 'development', '1', [false, false, true]],
  [true, 'production', undefined, [false, false, false]],
  [true, 'production', '1', [true, false, true]],
  [true, 'development', undefined, [true, false, true]],
  [true, 'development', '1', [true, false, true]],
  [true, undefined, undefined, [true, false, true]],
  [true, 'production', 'true', [false, false, false]],
] as const)('checks host and process opt-in for dev=%s NODE_ENV=%s JINI_AGENT_DOOR=%s',
  async (dev, mode, optIn, expected) => {
    const env = { NODE_ENV: mode, JINI_AGENT_DOOR: optIn };
    for (const [index, options] of [{}, { enabled: false }, { enabled: true }].entries()) {
      const start = vi.fn(startMcpHttpToolServer);
      const publish = vi.fn(publishDoor);
      const door = await mountAgentDoor({ ...options, appId, dev, env, startMcpHttpToolServer: start, publishDoor: publish });
      try {
        expect(start).toHaveBeenCalledTimes(expected[index] ? 1 : 0);
        expect(publish).toHaveBeenCalledTimes(expected[index] ? 1 : 0);
      } finally { await door.close(); }
    }
  });

it('silences default production audit while preserving host audit events', async () => {
  const env = { NODE_ENV: 'production', JINI_AGENT_DOOR: '1' };
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const audit = vi.fn();
  for (const options of [{}, { audit }]) {
    const door = await mountAgentDoor({ ...ports, appId, dev: false, enabled: true, env, ...options });
    try {
      expect((await post('approvals.list')).status).toBe(200);
    } finally { await door.close(); }
  }
  expect(info).not.toHaveBeenCalled();
  expect(audit).toHaveBeenCalledExactlyOnceWith({ tool: 'approvals.list', ok: true, durationMs: expect.any(Number) });
});

it('bounds renderer calls and withdraws a timed-out send before the renderer connects', async () => {
  const target = createDoorChannel();
  const start = vi.fn(startMcpHttpToolServer);
  const door = await mountAgentDoor({ ...ports, appId, dev: true, target, startMcpHttpToolServer: start });
  try {
    const send = start.mock.calls[0]![0].tools.find(tool => tool.name === 'chat.send')!;
    vi.useFakeTimers();
    const result = send.handler({ args: { text: 'expired' }, ctx: { baseUrl: '', fetchImpl: fetch } });
    const failed = expect(result).rejects.toThrow('Renderer call timed out');
    await vi.advanceTimersByTimeAsync(10000);
    await failed;
    const next = target.binding({ kind: 'next' });
    target.close();
    expect(await next).toEqual({ kind: 'closed' });
  } finally { vi.useRealTimers(); await door.close(); }
});

it('keeps a card wake-up when the outstanding read later rejects', async () => {
  const registry = createApprovalRegistry('surface');
  const snapshot = { cursor: 3, events: [], text: '', status: 'running' as const, done: false, pending: false };
  let fail!: (error: Error) => void;
  const read = vi.fn(async () => snapshot).mockImplementationOnce(() => new Promise((_, reject) => {
    fail = reject;
    registry.register({ runId: 'r', choices: ['yes'] }, () => true);
  }));
  const input = { runId: 'r', cursor: 3, waitMs: 5000 };
  expect(await readWithApprovals(read, input, [registry])).toEqual({ ...snapshot, pending: true });
  fail(new Error('disconnected'));
  expect(read).toHaveBeenLastCalledWith({ ...input, waitMs: 0 });
  await expect(readWithApprovals(async () => { throw new Error('active read failed'); }, input, [registry]))
    .rejects.toThrow('active read failed');
});

it('rejects a symlink to an otherwise valid private launch record', async () => {
  if (!process.getuid) return;
  const door = await mountAgentDoor({ ...ports, appId, dev: true });
  const original = registry + '.original';
  try {
    await rename(registry, original);
    try {
      await symlink(original, registry);
      try {
        await expect(promisify(execFile)(process.execPath, [bin, 'door', '--app', appId], { timeout: 4000 }))
          .rejects.toMatchObject({ code: 1, stdout: '', stderr: 'Cannot discover a running door. Usage: jini-mcp door --app <id>\n' });
      } finally { await unlink(registry); }
    } finally { await rename(original, registry); }
  } finally { await door.close(); }
});

it('fails closed when the host omits the process environment', async () => {
  const start = vi.fn(startMcpHttpToolServer);
  const door = await mountAgentDoor({ appId, startMcpHttpToolServer: start, publishDoor, dev: true, enabled: true });
  await door.close();
  expect(start).not.toHaveBeenCalled();
});

it('bounds a custom target that ignores cancellation', async () => {
  const target = { call: () => new Promise<DoorReply>(() => {}), close: vi.fn() };
  const start = vi.fn(startMcpHttpToolServer);
  const door = await mountAgentDoor({ ...ports, appId, dev: true, target, startMcpHttpToolServer: start });
  try {
    const list = start.mock.calls[0]![0].tools.find(tool => tool.name === 'chat.list')!;
    vi.useFakeTimers();
    const result = list.handler({ args: {}, ctx: { baseUrl: '', fetchImpl: fetch } });
    const failed = expect(result).rejects.toThrow('Renderer call timed out');
    await vi.advanceTimersByTimeAsync(10000);
    await failed;
  } finally { vi.useRealTimers(); await door.close(); }
  expect(target.close).toHaveBeenCalledTimes(1);
});

it('ignores ambiguous wake-ups and audits the development read without its arguments', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const chat = fromChatTransport({
    startRun: async () => ({ runId: 'private-run' }), stopRun: async () => {},
    fetchRunStatus: async () => null, reattachRun: async () => {},
  }, () => ({ conversationId: 'c' }));
  const duplicate = { id: 'duplicate', runId: 'private-run', choices: ['yes'] };
  const source = { source: 'dialog', list: async () => [duplicate, duplicate], answer: async () => ({ accepted: false }) };
  const door = await mountAgentDoor({ ...ports, appId, dev: true, chat, approvals: [source] });
  try {
    const { runId } = await chat.send({ text: 'hello' });
    const result = await (await post('chat.read', { runId })).json();
    expect(JSON.parse(result.result.content[0].text)).toMatchObject({ pending: false, done: false });
    expect(info).toHaveBeenCalledExactlyOnceWith('[agent-door] audit', {
      tool: 'chat.read', ok: true, durationMs: expect.any(Number),
    });
  } finally { await door.close(); }
});
