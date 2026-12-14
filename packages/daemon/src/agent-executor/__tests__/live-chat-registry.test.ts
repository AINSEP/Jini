import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import type { ExecutorScope, StagedLaunch } from '../launch.js';
import { DEFAULT_DORMANT_LEASE_MS, DEFAULT_LIVE_CHAT_IDLE_MS, type ResolvedLiveChats } from '../live-chat/options.js';
import { createLiveChatPool } from '../live-chat/pool.js';
import type { PeerInboxPort } from '../live-chat/ports.js';
import { createLiveChatRegistry, LIVE_CHAT_CRASH_LIMIT, LIVE_CHAT_CRASH_WINDOW_MS, type LiveChatRunInput } from '../live-chat/registry.js';
import type { LiveChatAdapter, LiveSession, LiveSessionPorts } from '../live-chat/session.js';

const LIVE_DEF = { id: 'claude', liveChat: { transport: 'claude-stream-json', peerTurns: 'gated' } } as const;

/** A session double whose owner turn stays active until the test finishes it. */
function fakeSession(ports: LiveSessionPorts) {
  let active = false;
  let waiters: (() => void)[] = [];
  const binds: string[] = [];
  const settle = () => { const ready = waiters; waiters = []; for (const wake of ready) wake(); };
  const session: LiveSession & { binds: string[]; finish(): void; stopped: boolean; crash(): Promise<void> } = {
    chat: ports.chat, binds, stopped: false,
    idle: () => !active, active: () => active,
    whenIdle: () => active ? new Promise<void>(resolve => { waiters.push(resolve); }) : Promise.resolve(),
    compatible: () => true,
    start: vi.fn(),
    bind: async ({ input }) => {
      active = true;
      binds.push(input.runId);
      return { child: {} as ChildProcess, turn: { ownerMessageId: input.runId } as never };
    },
    finish: () => { active = false; settle(); },
    stop: async (exited?: boolean) => {
      if (session.stopped) return;
      session.stopped = true;
      active = false;
      settle();
      ports.forget({ crashed: exited === true });
    },
    crash: () => session.stop(true),
  };
  return session;
}

function harness({ limit = 4, inbox, allow = true }: { limit?: number; inbox?: PeerInboxPort; allow?: boolean } = {}) {
  let clock = 5_000_000;
  const events: { runId: string; data: Record<string, unknown> }[] = [];
  const cancels = new Map<string, () => void>();
  const sessions: ReturnType<typeof fakeSession>[] = [];
  const live: ResolvedLiveChats = {
    hold: () => () => {}, revoke: undefined, record: async () => {}, inbox,
    pool: createLiveChatPool({ limit }), idleMs: DEFAULT_LIVE_CHAT_IDLE_MS, dormantLeaseMs: DEFAULT_DORMANT_LEASE_MS, pollMs: 2000, allow,
    scheduler: { schedule: () => () => {} },
  };
  const adapter: LiveChatAdapter = {
    launch: async ({ chat }) => ({ key: 'key-' + chat.chatId, name: 'addr-' + chat.chatId, config: 'cfg', invocation: {} as never, servers: {}, setOwner: () => {} }),
    createSession: ports => { const session = fakeSession(ports); sessions.push(session); return session; },
  };
  const scope = {
    lifecycle: {
      emit: async ({ runId, input }: { runId: string; input: { data: Record<string, unknown> } }) => { events.push({ runId, data: input.data }); },
      onCancelRequested: ({ runId, listener }: { runId: string; listener: () => void }) => { cancels.set(runId, listener); return () => { cancels.delete(runId); }; },
    },
  } as unknown as ExecutorScope;
  const spawn = vi.fn(() => ({ child: {} as ChildProcess, ready: Promise.resolve() }));
  const registry = createLiveChatRegistry(live, { adapters: { 'claude-stream-json': adapter }, logger: { warn: () => {} }, now: () => clock });
  const staged = ({ runId, chat, def = LIVE_DEF }: { runId: string; chat: LiveChatRunInput; def?: object }) =>
    ({ prepared: { admitted: { input: { runId, cwd: '/w', agentId: 'claude', prompt: 'hi', liveChat: chat }, def } } }) as unknown as StagedLaunch;
  const acquire = (runId: string, chat: LiveChatRunInput, def?: object) => registry.acquire({ scope, staged: staged({ runId, chat, ...(def ? { def } : {}) }), spawn });
  const statuses = (runId: string) => events.filter(event => event.runId === runId).map(event => event.data);
  return { registry, acquire, sessions, spawn, statuses, cancels, advance: (ms: number) => { clock += ms; } };
}

const chatA: LiveChatRunInput = { workspaceId: 'w', principalId: 'ana', chatId: 'a' };
const chatB: LiveChatRunInput = { workspaceId: 'w', principalId: 'ana', chatId: 'b' };

describe('live chat registry', () => {
  it('queues an owner message behind the answer in progress and reuses the same process', async () => {
    const h = harness();
    expect(await h.acquire('r1', chatA)).toBeDefined();
    let second: unknown;
    const queued = h.acquire('r2', chatA).then(value => { second = value; });
    await Promise.resolve();
    expect(second).toBeUndefined();
    h.sessions[0]!.finish();
    await queued;
    expect(second).toBeDefined();
    expect(h.spawn).toHaveBeenCalledOnce();
    expect(h.sessions[0]!.binds).toEqual(['r1', 'r2']);
    expect(h.statuses('r2')).toEqual([{ type: 'live_chat_status', peerTurns: 'gated', address: 'addr-a', state: 'awake' }]);
  });

  it('ends a queued message with LIVE_CHAT_CANCELLED when the owner cancels it', async () => {
    const h = harness();
    await h.acquire('r1', chatA);
    const queued = h.acquire('r2', chatA);
    await vi.waitFor(() => expect(h.cancels.has('r2')).toBe(true));
    h.cancels.get('r2')!();
    await expect(queued).rejects.toMatchObject({ code: 'LIVE_CHAT_CANCELLED',
      message: 'The message was cancelled while it waited for the previous answer.' });
    expect(h.cancels.has('r2')).toBe(false);
    expect(h.sessions[0]!.binds).toEqual(['r1']);
  });

  it(`stops keeping a process after ${LIVE_CHAT_CRASH_LIMIT} crashes in ten minutes, and forgets crashes outside that window`, async () => {
    const h = harness();
    for (let i = 0; i < LIVE_CHAT_CRASH_LIMIT; i += 1) {
      await h.acquire('crash-' + i, chatA);
      await h.sessions.at(-1)!.crash();
    }
    expect(await h.acquire('r-after', chatA)).toBeUndefined();
    expect(h.spawn).toHaveBeenCalledTimes(LIVE_CHAT_CRASH_LIMIT);
    expect(h.statuses('r-after')).toEqual([{ type: 'live_chat_status', peerTurns: 'gated', address: 'addr-a', state: 'unavailable',
      reason: 'The agent stopped unexpectedly three times in ten minutes, so this chat will not stay on. Close and reopen the chat to try again.' }]);
    h.advance(LIVE_CHAT_CRASH_WINDOW_MS + 1);
    expect(await h.acquire('r-later', chatA)).toBeDefined();
  });

  it('runs one-shot and says the pool is busy when every live chat is answering', async () => {
    const h = harness({ limit: 1 });
    await h.acquire('r1', chatA);
    expect(await h.acquire('r2', chatB)).toBeUndefined();
    const detail = 'All 1 live chats are busy. This answer will disconnect when it finishes.';
    expect(h.statuses('r2')).toEqual([
      { type: 'live_chat_status', peerTurns: 'gated', address: 'addr-b', state: 'busy', reason: detail },
      { type: 'status', label: 'peer_unavailable', detail },
    ]);
    expect(h.spawn).toHaveBeenCalledOnce();
  });

  it('runs one-shot and closes the idle process when the chat turns Always on off', async () => {
    const h = harness();
    await h.acquire('r1', chatA);
    h.sessions[0]!.finish();
    expect(await h.acquire('r2', { ...chatA, alwaysOn: false })).toBeUndefined();
    expect(h.sessions[0]!.stopped).toBe(true);
    expect(h.spawn).toHaveBeenCalledOnce();
  });

  it('runs every chat one-shot when the host does not allow Always on', async () => {
    const h = harness({ allow: false });
    expect(await h.acquire('r1', chatA)).toBeUndefined();
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it('marks a runtime without a live transport asleep and record-only when a peer inbox exists', async () => {
    const inbox = { hold: vi.fn(), release: vi.fn(), pendingFor: () => [], ack: vi.fn(), send: vi.fn(), close: vi.fn() } as unknown as PeerInboxPort;
    const withInbox = harness({ inbox });
    const resumeDef = { id: 'gemini', resumesSessionViaCli: true };
    expect(await withInbox.acquire('r1', chatA, resumeDef)).toBeUndefined();
    expect(withInbox.statuses('r1')).toEqual([{ type: 'live_chat_status', state: 'asleep', peerTurns: 'record-only',
      address: expect.stringMatching(/^chat-[0-9a-f]{10}$/),
      reason: 'This agent does not stay up between turns. Peer messages are saved and read on your next message.' }]);
    const without = harness();
    expect(await without.acquire('r1', chatA, resumeDef)).toBeUndefined();
    expect(without.statuses('r1')).toEqual([]);
  });

  it('closes only the named chat, and only idle ones when asked', async () => {
    const h = harness();
    await h.acquire('r1', chatA);
    await h.acquire('r2', chatB);
    await h.registry.close({ chatId: 'b', idleOnly: true });
    expect(h.sessions.map(session => session.stopped)).toEqual([false, false]);
    await h.registry.close({ chatId: 'b', principalId: 'ana' });
    expect(h.sessions.map(session => session.stopped)).toEqual([false, true]);
    await h.registry.close({ chatId: 'a', principalId: 'someone-else' });
    expect(h.sessions[0]!.stopped).toBe(false);
  });
});
