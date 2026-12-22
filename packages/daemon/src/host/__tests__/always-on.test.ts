import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { fixtureLaunchModel } from '../../agent-executor/__tests__/model-discovery-fixture.js';
import { agentRuntimeFixture, runtimeFixture } from '../../agent-executor/__tests__/runtime-fixture.js';
import { createJsonConversationStore } from '../store/json.js';
import { createSqlitePeerTurnStore } from '../../agent-executor/live-chat/node.js';
import { fixture as sqliteFixture } from './sqlite-conversation-fixture.js';
import { boot, fixture } from './fixture.js';

// A real stream-json subprocess reports its own PID for every prompt and exits on EOF.
const fakeAgent = `
const { appendFileSync } = require('node:fs');
const send = frame => console.log(JSON.stringify(frame));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const frame = JSON.parse(line);
  if (frame.type === 'control_request') {
    if (frame.request.subtype === 'mcp_set_servers') {
      const { command, env } = frame.request.servers.jini;
      appendFileSync('servers', JSON.stringify([command, env.JINI_RUN_ID, env.JINI_DAEMON_TOKEN]) + '\\n');
    }
    send({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } });
  } else if (frame.type === 'user') {
    appendFileSync('turns', process.pid + '\\n');
    send({ ...frame, isReplay: true });
    send({ type: 'assistant', message: { id: frame.uuid, stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } });
    send({ type: 'result', stop_reason: 'end_turn', usage: { input_tokens: 1 }, total_cost_usd: 0 });
  }
});`;

async function setup(multiPrincipal = false, agentId = 'claude', mailbox = true) {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-live-'));
  const executable = join(dir, agentId);
  writeFileSync(executable, fakeAgent);
  const children: ChildProcess[] = [];
  const { required } = fixture();
  let value: unknown = {};
  required.conversations = createJsonConversationStore<never>({
    file: { read: () => ({ state: 'ok', value }), write: next => { value = next.value; }, withLock: ({ critical }) => critical() },
    now: Date.now, newId: () => 'a',
  });
  await required.conversations.create({});
  required.run.workDir = dir;
  required.run.hostEnv = { PATH: '/bin', HOME: join(dir, 'owner-home') };
  required.run.runtime = runtimeFixture({ spawn: (_command, args, options) => {
    const script = agentId === 'aider' ? "console.log('done')" : fakeAgent;
    const child = spawn(process.execPath, ['-e', script, '--', ...args], options);
    children.push(child);
    return child;
  } });
  required.run.agentRuntime = agentRuntimeFixture({
    resolveModelForLaunch: fixtureLaunchModel,
    resolveAgentLaunch: () => ({ selectedPath: executable, pathResolvedPath: executable, configuredOverridePath: null,
      launchPath: executable, launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
    applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {},
    capabilities: () => ({ sessionName: true, replayUserMessages: true }),
  });
  // A background turn has a session id and no conversation.
  const plan = required.turn.plan;
  required.turn.plan = async args => {
    const value = await plan(args);
    if (args.input.prompt !== 'background') return value;
    return { ...value, runOptions: { ...value.runOptions, newSessionId: '00000000-0000-4000-8000-000000000001' } };
  };
  const hold = vi.fn();
  if (multiPrincipal) required.run.executorOptions = { liveChats: { multiPrincipal } };
  if (!mailbox || agentId === 'aider') {
    required.run.executorOptions = { liveChats: { mailbox, inbox: {
      hold, release: vi.fn(), pendingFor: () => [], ack: vi.fn(), send: vi.fn(), close: vi.fn(),
    } } };
  }
  const host = await boot(required);
  onTestFinished(async () => {
    for (const child of children) if (child.exitCode === null) child.kill();
    await host.close({});
    rmSync(dir, { recursive: true, force: true });
  });
  async function turn(conversationId: string) {
    const { runId } = await host.startTurn({ agentId, prompt: 'hello' }, { conversationId, model: 'model-a' });
    expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('succeeded');
    return runId;
  }
  const lines = (file: string) => readFileSync(join(dir, file), 'utf8').trim().split('\n');
  return { host, turn, children, lines, hold, store: required.conversations };
}

it('reuses a process only within a conversation, rotates stdio credentials and drains on removal and close', async () => {
  const { host, turn, children, lines, store } = await setup();
  const first = await turn('a');
  const second = await turn('a');
  const third = await turn('b');
  expect(children).toHaveLength(2);
  const [a, b] = children;
  expect(a!.pid).not.toBe(b!.pid);
  expect(lines('turns').map(Number)).toEqual([a!.pid, a!.pid, b!.pid]);
  expect(lines('servers').map(line => JSON.parse(line))).toEqual([
    ['bridge', first, 'token-1'], ['bridge', second, 'token-2'], ['bridge', third, 'token-3'],
  ]);
  await store.remove({ id: 'a' });
  await vi.waitFor(() => expect(a!.exitCode).toBe(0));
  expect(b!.exitCode).toBeNull();
  await host.close({});
  await vi.waitFor(() => expect(b!.exitCode).toBe(0));
});

it('keeps live chats on when a turn without a conversation follows one with it', async () => {
  const { host, turn, children, lines } = await setup();
  await turn('a');
  const { runId } = await host.startTurn({ agentId: 'claude', prompt: 'background' }, { model: 'model-a' });
  expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('succeeded');
  await turn('a');
  // The fixture's principal is 'owner': a derived 'local-owner' would have locked this third turn out.
  expect(children).toHaveLength(2);
  expect(lines('turns').map(Number)).toEqual([children[0]!.pid, children[1]!.pid, children[0]!.pid]);
});

it('runs hosted turns one-shot even for the same conversation', async () => {
  const { turn, children, lines } = await setup(true);
  await turn('a');
  await turn('a');
  expect(children).toHaveLength(2);
  expect(children[0]!.pid).not.toBe(children[1]!.pid);
  expect(lines('turns').map(Number)).toEqual(children.map(child => child.pid));
  expect(children.map(child => child.exitCode)).toEqual([0, 0]);
});

it('deletes through a custom store without notifications and closes the matching process and history', async () => {
  const { required } = fixture();
  const remove = vi.fn();
  required.conversations.remove = remove;
  const peerTurns = { record: vi.fn(), remove: vi.fn() };
  required.run.executorOptions = { liveChats: { peerTurns } };
  const closeLiveChats = vi.fn(async () => {});
  const host = await boot(required, { makeAgentExecutor: () => ({
    run: async () => {}, claimUserMessages: () => [], sendUserMessage: async () => 'not-running', closeLiveChats,
  }) });
  onTestFinished(() => host.close({}));
  await host.deleteConversation({ id: 'custom' });
  expect(remove).toHaveBeenCalledWith({ id: 'custom' });
  expect(closeLiveChats).toHaveBeenCalledWith({ chatId: 'custom', principalId: 'owner' });
  expect(peerTurns.remove).toHaveBeenCalledWith({ chatId: 'custom', principalId: 'owner', workspaceId: 'audit-workspace' });
});

it('unsubscribes the removal listener when composition fails after subscription', async () => {
  const { required, app } = fixture();
  const unsubscribe = vi.fn();
  required.conversations.onRemoved = () => unsubscribe;
  Object.defineProperty(required.tools, 'capabilityToolIds', { get() { throw new Error('invalid tool ids'); } });
  await expect(boot(required)).rejects.toThrow('invalid tool ids');
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(app.close).toHaveBeenCalledOnce();
});

it('keeps the same live process when only the mailbox is locked', async () => {
  const { turn, children, lines, hold } = await setup(false, 'claude', false);
  await turn('a');
  await turn('a');
  expect(children).toHaveLength(1);
  expect(lines('turns').map(Number)).toEqual([children[0]!.pid, children[0]!.pid]);
  expect(hold).not.toHaveBeenCalled();
});

it('runs Aider one-shot on successive owner turns without taking a mailbox lease', async () => {
  const { turn, children, hold } = await setup(false, 'aider');
  await turn('a');
  await turn('a');
  expect(children.map(child => child.exitCode)).toEqual([0, 0]);
  expect(children[0]!.pid).not.toBe(children[1]!.pid);
  expect(hold).not.toHaveBeenCalled();
});

it('purges saved peer turns on direct SQLite conversation removal even without an active session', async () => {
  const { store, db } = await sqliteFixture({});
  const { id } = await store.create({});
  const { required } = fixture();
  const peerTurns = createSqlitePeerTurnStore({ db });
  required.run.executorOptions = { liveChats: { peerTurns } };
  required.conversations = { ...store, loadMessages: async () => [] };
  const host = await boot(required);
  onTestFinished(() => host.close({}));
  const chat = { workspaceId: 'audit-workspace', principalId: 'owner', chatId: id };
  peerTurns.record({ id: 'receipt', chat, address: 'chat', plane: 'mailbox', mode: 'record-only',
    messageId: 'm', sender: 'peer', text: 'hello', status: 'received', at: 1 });
  expect(peerTurns.pending({ address: 'chat' })).toHaveLength(1);
  await store.remove({ id });
  expect(peerTurns.pending({ address: 'chat' })).toEqual([]);
});
