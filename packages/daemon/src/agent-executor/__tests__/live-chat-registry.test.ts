import { getAgentDef } from '@jini-ai/agent-runtime';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import type { ExecutorScope, StagedLaunch } from '../launch.js';
import { DEFAULT_DORMANT_LEASE_MS, DEFAULT_LIVE_CHAT_IDLE_MS, type ResolvedLiveChats } from '../live-chat/options.js';
import { effectiveLaunchSelection } from '../live-chat/effective-selection.js';
import { LiveChatLaunchError, toWarmChatError } from '../live-chat/errors.js';
import { chatPeerIdentity, legacyPeerName } from '../live-chat/identity.js';
import { createLiveChatPool } from '../live-chat/pool.js';
import type { PeerInboxMessage, PeerInboxPort } from '../live-chat/ports.js';
import { createLiveChatRegistry, liveChatOf, LIVE_CHAT_CRASH_LIMIT, LIVE_CHAT_CRASH_WINDOW_MS, type LiveChatRunInput } from '../live-chat/registry.js';
import type { LiveChatAdapter, LiveSession, LiveSessionPorts } from '../live-chat/session.js';

const LIVE_DEF = getAgentDef({ id: 'claude' })!;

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
    // Like the real session: a second bind while a turn holds the process is refused.
    bind: async ({ input }) => {
      if (active) throw new Error(`double bind: ${input.runId} while ${binds.at(-1)} is bound`);
      await Promise.resolve();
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

function harness({ limit = 4, inbox, allow = true, legacy = false, multiPrincipal = false, asks = false, deletes = false, failStatusFor }: {
  limit?: number; inbox?: PeerInboxPort; allow?: boolean; legacy?: boolean; multiPrincipal?: boolean; asks?: boolean; deletes?: boolean; failStatusFor?: string;
} = {}) {
  const warnings: string[] = [];
  let clock = 5_000_000;
  const events: { runId: string; data: Record<string, unknown> }[] = [];
  const cancels = new Map<string, () => void>();
  const sessions: ReturnType<typeof fakeSession>[] = [];
  const live: ResolvedLiveChats = {
    hold: () => () => {}, revoke: undefined, record: async () => {}, inbox,
    pool: createLiveChatPool({ limit }), idleMs: DEFAULT_LIVE_CHAT_IDLE_MS, dormantLeaseMs: DEFAULT_DORMANT_LEASE_MS, pollMs: 2000, allow, multiPrincipal, legacy,
    scheduler: { schedule: () => () => {} },
  };
  const adapter: LiveChatAdapter = {
    launch: async ({ chat }) => ({ key: 'key-' + chat.chatId, name: 'addr-' + chat.chatId, config: 'cfg', invocation: {} as never, servers: {}, setOwner: () => {} }),
    createSession: ports => { const session = fakeSession(ports); sessions.push(session); return session; },
  };
  const filesystemTemps = new Map<string, string[]>();
  const removed: string[] = [];
  const scope = {
    agentRuntime: { strategies: { for: () => ({ liveChatWire: { personalToolApproval: 'supported', nativeDeleteApproval: 'supported' } }) } },
    options: {
      ...(asks ? { personalToolApproval: { approve: async () => ({ approved: false }) } } : {}),
      ...(deletes ? { nativeDeleteApproval: { requestApproval: async () => ({ approved: false }) } } : {}),
    },
    logger: { warn: ({ message }: { message: string }) => { warnings.push(message); } },
    filesystemTemps,
    cleanupFilesystemTemp: async ({ runId }: { runId: string }) => { removed.push(...filesystemTemps.get(runId) ?? []); filesystemTemps.delete(runId); },
    lifecycle: {
      emit: async ({ runId, input }: { runId: string; input: { data: Record<string, unknown> } }) => {
        if (runId === failStatusFor && input.data.state === 'awake') throw new Error('Status append failed');
        events.push({ runId, data: input.data });
      },
      onCancelRequested: ({ runId, listener }: { runId: string; listener: () => void }) => { cancels.set(runId, listener); return () => { cancels.delete(runId); }; },
    },
  } as unknown as ExecutorScope;
  const spawn = vi.fn(() => ({ child: {} as ChildProcess, ready: Promise.resolve() }));
  const registry = createLiveChatRegistry(live, { adapters: { 'claude-stream-json': adapter }, logger: { warn: ({ message }) => { warnings.push(message); } }, now: () => clock });
  const staged = ({ runId, chat, def = LIVE_DEF }: { runId: string; chat: LiveChatRunInput; def?: object }) =>
    ({ prepared: { resources: {}, admitted: { input: { runId, cwd: '/w', agentId: 'claude', prompt: 'hi', liveChat: chat }, def } } }) as unknown as StagedLaunch;
  const acquire = (runId: string, chat: LiveChatRunInput, def?: object) => registry.acquire({ scope, staged: staged({ runId, chat, ...(def ? { def } : {}) }), spawn });
  const singleTurn = (runId: string, chat: LiveChatRunInput) => registry.singleTurn({ scope, staged: staged({ runId, chat }), spawn });
  const statuses = (runId: string) => events.filter(event => event.runId === runId).map(event => event.data);
  return { registry, acquire, singleTurn, sessions, spawn, filesystemTemps, removed, statuses, cancels, warnings, advance: (ms: number) => { clock += ms; } };
}

const chatA: LiveChatRunInput = { workspaceId: 'w', principalId: 'ana', chatId: 'a' };
const chatB: LiveChatRunInput = { workspaceId: 'w', principalId: 'ana', chatId: 'b' };

describe('effective launch selection', () => {
  it('reads flags and Codex config pairs from the argv, then falls back to the run input', () => {
    const none = { model: undefined, reasoning: undefined };
    expect(effectiveLaunchSelection({ ...none, args: ['-p', '--model', 'opus', '--effort', 'high'] })).toEqual({ model: 'opus', effort: 'high' });
    expect(effectiveLaunchSelection({ ...none, args: ['app-server', '-c', 'model="gpt"', '-c', 'model_reasoning_effort="low"'] }))
      .toEqual({ model: 'gpt', effort: 'low' });
    expect(effectiveLaunchSelection({ args: ['acp'], model: 'picked', reasoning: 'medium' })).toEqual({ model: 'picked', effort: 'medium' });
    expect(effectiveLaunchSelection({ ...none, args: [] })).toEqual({});
  });

  it('reports a requested setting the launch argv cannot carry instead of claiming it', () => {
    const selection = effectiveLaunchSelection({ args: ['-x', '--mode', 'deep'], model: 'deep', reasoning: 'high' }, { fromArgv: true });
    expect(selection).toEqual({ model: 'deep', notApplied: [{ setting: 'effort', code: 'LIVE_CHAT_EFFORT_NOT_APPLIED',
      reason: expect.stringContaining('"high"') }] });
  });
});

describe('single turns for tool approvals', () => {
  it.each([{ asks: true }, { deletes: true }])('runs and stops a single-turn session with %j', async (options) => {
    const h = harness(options);
    expect(await h.singleTurn('r1', chatA)).toBeDefined();
    expect([h.sessions[0]!.chat, h.sessions[0]!.binds, h.sessions[0]!.stopped]).toEqual([chatA, ['r1'], false]);
    h.sessions[0]!.finish();
    await vi.waitFor(() => expect(h.sessions[0]!.stopped).toBe(true));
  });

  it('starts nothing without the approval port', async () => {
    const h = harness();
    expect(await h.singleTurn('r1', chatA)).toBeUndefined();
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it('goes one-shot, keeping the run\'s scratch folder, when the process does not start', async () => {
    const h = harness({ asks: true });
    h.filesystemTemps.set('r1', ['/tmp/r1']);
    h.spawn.mockImplementationOnce(() => ({ child: {} as ChildProcess, ready: Promise.reject(new Error('spawn claude ENOENT')) }));
    expect(await h.singleTurn('r1', chatA)).toBeUndefined();
    expect([h.sessions[0]!.stopped, h.filesystemTemps.get('r1'), h.removed]).toEqual([true, ['/tmp/r1'], []]);
    expect(h.warnings.at(-1)).toContain('PERSONAL_TOOL_APPROVAL_LAUNCH_FAILED');
  });
});

describe('live chat registry', () => {
  it('falls back to the per-turn launcher and reports missing live support once per runtime', async () => {
    const h = harness();
    const def = { id: 'aider' };
    expect(await h.acquire('r1', chatA, def)).toBeUndefined();
    expect(await h.acquire('r2', chatB, def)).toBeUndefined();
    expect(await h.acquire('r3', chatA, { id: 'pi' })).toBeUndefined();
    expect(h.spawn).not.toHaveBeenCalled();
    expect(h.warnings).toEqual([
      'LIVE_CHAT_UNSUPPORTED:aider No live chat adapter is available for aider. Each turn starts its own CLI process.',
      'LIVE_CHAT_UNSUPPORTED:pi No live chat adapter is available for pi. Each turn starts its own CLI process.',
    ]);
  });

  it('runs one-shot with a reason, keeping the run\'s scratch folder, when the process does not start', async () => {
    const h = harness();
    h.filesystemTemps.set('r1', ['/tmp/r1']);
    h.spawn.mockImplementationOnce(() => ({ child: {} as ChildProcess, ready: Promise.reject(new Error('spawn claude ENOENT')) }));
    expect(await h.acquire('r1', chatA)).toBeUndefined();
    expect([h.sessions[0]!.stopped, h.filesystemTemps.get('r1'), h.removed]).toEqual([true, ['/tmp/r1'], []]);
    expect(h.statuses('r1')[0]).toMatchObject({ type: 'live_chat_status', state: 'unavailable',
      reason: 'The agent could not stay on for this chat, so this message runs on its own: spawn claude ENOENT (LIVE_CHAT_LAUNCH_FAILED)' });
    expect(await h.acquire('r2', chatA)).toBeDefined();
  });

  it.each([false, true])('stops an undispatched session if publishing its awake status fails (reuse: %s)', async (reuse) => {
    const h = harness({ failStatusFor: 'failed' });
    if (reuse) {
      expect(await h.acquire('first', chatA)).toBeDefined();
      h.sessions[0]!.finish();
    }
    await expect(h.acquire('failed', chatA)).rejects.toThrow('Status append failed');
    expect(h.sessions[0]!.stopped).toBe(true);
    expect(await h.acquire('next', chatA)).toBeDefined();
    expect(h.spawn).toHaveBeenCalledTimes(2);
  });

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

  it('retires an active process after its settings-changing turn can reply', async () => {
    const h = harness();
    await h.acquire('settings-turn', chatA);
    await h.registry.close({ afterTurn: true });
    const previous = h.sessions[0]!;
    expect(previous.active()).toBe(true);
    expect(previous.stopped).toBe(false);
    previous.finish();
    await vi.waitFor(() => expect(previous.stopped).toBe(true));
    await h.acquire('next-turn', chatA);
    expect(h.spawn).toHaveBeenCalledTimes(2);
    expect(h.sessions[1]!.binds).toEqual(['next-turn']);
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
      reason: 'This agent runs one turn at a time and does not receive local peer mail.' }]);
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

  it('binds queued owner turns one at a time, in order, when one answer wakes them all', async () => {
    const h = harness();
    await h.acquire('r1', chatA);
    const order: string[] = [];
    const queued = ['r2', 'r3', 'r4'].map(runId => h.acquire(runId, chatA).then(bound => { order.push(runId); return bound; }));
    await vi.waitFor(() => expect(h.cancels.size).toBe(3));
    for (const [index, runId] of ['r2', 'r3', 'r4'].entries()) {
      h.sessions[0]!.finish();
      await vi.waitFor(() => expect(order).toHaveLength(index + 1));
      expect(order.at(-1)).toBe(runId);
      expect(h.sessions[0]!.binds.at(-1)).toBe(runId);
    }
    expect((await Promise.all(queued)).every(Boolean)).toBe(true);
    expect(h.sessions[0]!.binds).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(h.spawn).toHaveBeenCalledOnce();
  });

  it('keeps the earlier waiter ahead of arrivals after the queue tail cancels', async () => {
    const h = harness();
    await h.acquire('r1', chatA);
    const second = h.acquire('r2', chatA);
    const third = h.acquire('r3', chatA);
    await vi.waitFor(() => expect(h.cancels.has('r3')).toBe(true));
    h.cancels.get('r3')!();
    await expect(third).rejects.toMatchObject({ code: 'LIVE_CHAT_CANCELLED' });
    const fourth = h.acquire('r4', chatA);
    await vi.waitFor(() => expect(h.cancels.has('r4')).toBe(true));
    h.sessions[0]!.finish();
    await second;
    expect(h.sessions[0]!.binds).toEqual(['r1', 'r2']);
    h.sessions[0]!.finish();
    expect(await fourth).toBeDefined();
  });

  it('lets a turn queued behind another queued turn cancel, and keeps the rest of the queue moving', async () => {
    const h = harness();
    await h.acquire('r1', chatA);
    const second = h.acquire('r2', chatA);
    const third = h.acquire('r3', chatA);
    await vi.waitFor(() => expect(h.cancels.has('r3')).toBe(true));
    h.cancels.get('r3')!();
    await expect(third).rejects.toMatchObject({ code: 'LIVE_CHAT_CANCELLED' });
    h.sessions[0]!.finish();
    expect(await second).toBeDefined();
    h.sessions[0]!.finish();
    expect(await h.acquire('r4', chatA)).toBeDefined();
    expect(h.sessions[0]!.binds).toEqual(['r1', 'r2', 'r4']);
  });

  it('keeps 0.7.19 behaviour for the warmClaude alias: an overlapping message fails at once with WARM_CHAT text', async () => {
    const h = harness({ legacy: true });
    await h.acquire('r1', chatA);
    await expect(h.acquire('r2', chatA)).rejects.toMatchObject({ code: 'WARM_CHAT_LAUNCH_FAILED',
      message: 'Claude is still answering in this chat. Wait for it to finish and try again.' });
    expect(h.cancels.has('r2')).toBe(false);
    h.sessions[0]!.finish();
    expect(await h.acquire('r3', chatA)).toBeDefined();
    expect(h.sessions[0]!.binds).toEqual(['r1', 'r3']);
  });

  it('maps live-chat errors to the codes and text 0.7.19 shipped', () => {
    const closed = toWarmChatError(new LiveChatLaunchError('The chat was closed. Reopen it to reconnect.', 'LIVE_CHAT_CLOSED'));
    expect(closed).toMatchObject({ code: 'WARM_CHAT_LAUNCH_FAILED', message: 'Claude was closed. Reopen the chat to reconnect.' });
    const tools = toWarmChatError(new LiveChatLaunchError('Claude Code could not load the tool server.', 'LIVE_CHAT_TOOL_SERVER_FAILED'));
    expect(tools).toMatchObject({ code: 'WARM_CHAT_TOOL_SERVER_FAILED', message: 'Claude Code could not load the tool server.' });
    expect(toWarmChatError(new LiveChatLaunchError('x', 'LIVE_CHAT_PEER_ACTIVE'))).toMatchObject({ code: 'WARM_CHAT_PEER_ACTIVE' });
    expect(toWarmChatError(new LiveChatLaunchError('x', 'LIVE_CHAT_CONFIG_MISSING'))).toMatchObject({ code: 'WARM_CHAT_CONFIG_MISSING' });
    // 0.7.19 gave any other failure (a missing CLI's spawn ENOENT, an adapter throw) its generic text and code.
    expect(toWarmChatError(new Error('spawn claude ENOENT'))).toMatchObject({ code: 'WARM_CHAT_LAUNCH_FAILED',
      message: 'Claude could not open a private chat with the requested tool permissions: spawn claude ENOENT. Check Claude Code and send your message again.' });
    expect(toWarmChatError('not an Error')).toMatchObject({ code: 'WARM_CHAT_LAUNCH_FAILED',
      message: 'Claude could not open a private chat with the requested tool permissions: not an Error. Check Claude Code and send your message again.' });
    const unmapped = new LiveChatLaunchError('already warm', 'WARM_CHAT_PEER_ACTIVE');
    expect(toWarmChatError(unmapped)).toBe(unmapped);
  });

  it('drains and locks before another principal can touch the mailbox', async () => {
    const { inbox, held } = mailInbox();
    const h = harness({ inbox });
    await h.acquire('r1', chatA);
    const addresses = [...held];
    expect(addresses).toContain('addr-a');
    const input = { runId: 'r2', agentId: 'claude', cwd: '/w', prompt: 'hi', liveChat: { ...chatB, principalId: 'ben' } };
    expect(await h.registry.preparePrompt({ def: LIVE_DEF, input })).toBe('hi');
    // r1 is still answering, so its process stays up until that turn ends.
    expect(h.sessions[0]!.stopped).toBe(false);
    expect(inbox.release).toHaveBeenCalledWith({ address: 'addr-a' });
    expect(held).toEqual(addresses);
    expect(await h.acquire('r3', chatA)).toBeUndefined();
    expect(h.warnings).toEqual([expect.stringContaining('second principal')]);
    for (const policy of [{ multiPrincipal: true }, { allow: false }]) {
      const locked = harness({ ...policy, inbox });
      expect(await locked.registry.preparePrompt({ def: LIVE_DEF, input })).toBe('hi');
      expect(await locked.acquire('r4', chatA)).toBeUndefined();
      expect(held).toEqual(addresses);
      expect(locked.warnings).toEqual([]);
    }
    h.sessions[0]!.finish();
    await vi.waitFor(() => expect(h.sessions[0]!.stopped).toBe(true));
  });

  it('runs a queued turn one-shot, without rebinding, when the lock lands during the running turn', async () => {
    const h = harness();
    await h.acquire('r1', chatA);
    const queued = h.acquire('r2', chatA);
    await new Promise(resolve => setTimeout(resolve, 0));
    await h.registry.preparePrompt({ def: LIVE_DEF, input: { runId: 'r3', agentId: 'claude', cwd: '/w', prompt: 'hi', liveChat: { ...chatB, principalId: 'ben' } } });
    expect(h.sessions[0]!.stopped).toBe(false);
    h.sessions[0]!.finish();
    expect(await queued).toBeUndefined();
    expect(h.sessions[0]!.binds).toEqual(['r1']);
    expect(h.sessions[0]!.stopped).toBe(true);
    expect(h.sessions).toHaveLength(1);
  });

  it('gives a run with liveChat false no identity, so it cannot lock the owner out', async () => {
    const h = harness();
    await h.acquire('r1', chatA);
    h.sessions[0]!.finish();
    const input = { runId: 'r2', agentId: 'claude', cwd: '/w', prompt: 'hi', liveChat: false as const, resumeSessionId: 's1',
      warmChat: { workspaceId: 'w', principalId: 'ben', chatId: 'b', siteName: 'site' } };
    expect(liveChatOf(input)).toBeUndefined();
    expect(await h.registry.preparePrompt({ def: LIVE_DEF, input })).toBe('hi');
    expect(h.sessions[0]!.stopped).toBe(false);
    expect(h.warnings).toEqual([]);
    expect(await h.acquire('r3', chatA)).toBeDefined();
  });
});

/** A peer inbox double: mail stays unread until the relay acknowledges it. */
function mailInbox() {
  const mail: PeerInboxMessage[] = [];
  const held: string[] = [];
  const inbox: PeerInboxPort = {
    hold: ({ address }) => { held.push(address); }, release: vi.fn(), send: () => ({ id: 'notice', hops: 4 }), close: vi.fn(),
    pendingFor: ({ addresses }) => mail.filter(message => addresses.includes(message.recipient)),
    ack: ({ ids }) => { for (const id of ids) mail.splice(mail.findIndex(message => message.id === id), 1); },
  };
  const deliver = (message: Pick<PeerInboxMessage, 'id' | 'recipient' | 'text'>) => { mail.push({ sender: 'terminal', hops: 1, automatic: true, ...message }); };
  return { inbox, held, deliver };
}

describe('live chat peer mail', () => {
  const address = chatPeerIdentity({ cwd: '/w', chat: chatA, agentId: 'claude' });
  const prompt = (h: ReturnType<typeof harness>, runId: string) =>
    h.registry.preparePrompt({ def: LIVE_DEF, input: { runId, agentId: 'claude', cwd: '/w', prompt: 'owner text', liveChat: chatA } });

  it('never registers a one-shot agent and releases an existing lease on an agent switch', async () => {
    const box = mailInbox();
    const h = harness({ inbox: box.inbox });
    // This one-shot test must not depend on the optional runtime being installed in the registry.
    const { liveChat: _liveCapability, ...base } = LIVE_DEF;
    const def = { ...base, id: 'gemini', resumesSessionViaCli: true };
    const input = { runId: 'other', agentId: def.id, cwd: '/w', prompt: 'owner', liveChat: chatA };
    expect(await h.registry.preparePrompt({ input, def })).toBe('owner');
    expect(box.held).toEqual([]);
    await prompt(h, 'live');
    expect(box.held).toContain(address.name);
    box.deliver({ recipient: address.name, id: 'private', text: 'not for gemini' });
    expect(await h.registry.preparePrompt({ input, def })).toBe('owner');
    expect(box.inbox.release).toHaveBeenCalledWith({ address: address.name });
    expect(await h.acquire('other', chatA, def)).toBeUndefined();
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it('gives mail back to the queue when a turn fails before dispatch, and delivers it once on the next good turn', async () => {
    const box = mailInbox();
    const h = harness({ inbox: box.inbox });
    await prompt(h, 'r0');
    box.deliver({ id: 'm1', recipient: address.name, text: 'from a peer' });
    for (const runId of ['refused', 'spawn-failed']) {
      expect(await prompt(h, runId)).toContain('from a peer');
      h.registry.settlePrompt({ runId, delivered: false });
    }
    await h.acquire('r1', chatA);
    expect(await prompt(h, 'cancelled')).toContain('from a peer');
    const cancelled = h.acquire('cancelled', chatA);
    await vi.waitFor(() => expect(h.cancels.has('cancelled')).toBe(true));
    h.cancels.get('cancelled')!();
    await expect(cancelled).rejects.toMatchObject({ code: 'LIVE_CHAT_CANCELLED' });
    h.registry.settlePrompt({ runId: 'cancelled', delivered: false });
    const good = await prompt(h, 'good');
    expect(good).toContain('from a peer');
    expect(good.endsWith('owner text')).toBe(true);
    h.registry.settlePrompt({ runId: 'good', delivered: true });
    h.registry.settlePrompt({ runId: 'good', delivered: false });
    expect(await prompt(h, 'next')).toBe('owner text');
  });

  it('holds the 0.7.19 address as an alias, so mail sent to the old name reaches the chat', async () => {
    const box = mailInbox();
    const h = harness({ inbox: box.inbox });
    const old = legacyPeerName(address);
    expect(old).toBe(address.name.replace(/[0-9a-f]{10}$/, address.key.slice(0, 10)));
    expect(old).not.toBe(address.name);
    await prompt(h, 'r0');
    expect(box.held).toEqual([address.name, old]);
    box.deliver({ id: 'm-old', recipient: old, text: 'to the old name' });
    expect(await prompt(h, 'r1')).toContain('to the old name');
  });
});
