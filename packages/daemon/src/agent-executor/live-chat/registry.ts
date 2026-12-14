import type { ChildProcess } from 'node:child_process';
import { resolveLiveChatCapability, type LiveChatCapability, type LiveChatTransport } from '@jini-ai/core/contracts/agents';
import type { RunAgentPayload } from '@jini-ai/protocol';
import type { AgentExecutorRunInput } from '../contracts.js';
import type { ExecutorScope, StagedLaunch } from '../launch.js';
import { claudeStreamJsonAdapter } from './adapters/claude-stream-json.js';
import { LiveChatLaunchError } from './errors.js';
import { chatPeerIdentity, type LiveChatIdentity } from './identity.js';
import type { ResolvedLiveChats } from './options.js';
import { createPeerRelay, type PeerRelay } from './peer-relay.js';
import { liveChatPoolFullDetail } from './pool.js';
import type { BoundLiveTurn, LiveBinding, LiveChatAdapter, LiveSession } from './session.js';

/** Trusted host identity for one chat run, plus the chat's resolved "Always on" value. */
export interface LiveChatRunInput extends LiveChatIdentity {
  /** The resolved setting (see `resolveAlwaysOn`). Absent means on. */
  readonly alwaysOn?: boolean;
}

/** Three unexpected exits inside ten minutes stop a chat from keeping a process until it is closed. */
export const LIVE_CHAT_CRASH_LIMIT = 3;
export const LIVE_CHAT_CRASH_WINDOW_MS = 10 * 60_000;

const DEFAULT_ADAPTERS: Partial<Record<LiveChatTransport, LiveChatAdapter>> = { 'claude-stream-json': claudeStreamJsonAdapter };

type Spawn = (invocation: StagedLaunch['invocation']) => { child: ChildProcess; ready: Promise<void> };
type Admission = { scope: ExecutorScope; staged: StagedLaunch; spawn: Spawn };
type LiveStatus = Extract<RunAgentPayload, { type: 'live_chat_status' }>;

/** The run's live-chat identity: `liveChat`, or the deprecated `warmChat` with `siteName` as the label. */
export function liveChatOf(input: Pick<AgentExecutorRunInput, 'liveChat' | 'warmChat'>): LiveChatRunInput | undefined {
  if (input.liveChat) return input.liveChat;
  if (!input.warmChat) return undefined;
  const { siteName, ...chat } = input.warmChat;
  return { ...chat, label: siteName };
}

function matches(chat: LiveChatIdentity, { chatId, principalId }: { chatId?: string | undefined; principalId?: string | undefined }) {
  return (!chatId || chatId === chat.chatId) && (!principalId || principalId === chat.principalId);
}

/**
 * Keeps each chat's agent process up between owner turns, for runtimes with a live transport, and
 * relays the local peer mailbox into every chat's next owner turn. One registry per executor.
 */
export function createLiveChatRegistry(live: ResolvedLiveChats, { adapters = DEFAULT_ADAPTERS, logger, now = Date.now }: {
  adapters?: Partial<Record<LiveChatTransport, LiveChatAdapter>>; logger: { warn(input: { message: string }): void }; now?: () => number;
}) {
  const entries = new Map<string, LiveSession>();
  const crashes = new Map<string, number[]>();
  const relay: PeerRelay | undefined = live.inbox ? createPeerRelay({ live, inbox: live.inbox, logger, now }) : undefined;
  let disposed = false;

  const isOn = (chat: LiveChatRunInput) => live.allow && chat.alwaysOn !== false;

  async function close({ chatId, principalId, idleOnly, shutdown }: {
    chatId?: string; principalId?: string; idleOnly?: boolean; shutdown?: boolean;
  }) {
    if (shutdown) disposed = true;
    await Promise.all(Array.from(entries.values()).filter(entry => matches(entry.chat, { chatId, principalId })
      && (!idleOnly || !entry.active())).map(entry => entry.stop()));
    if (shutdown) await relay?.close();
    else if (!idleOnly) await relay?.releaseWhere({ chatId, principalId });
    if (!idleOnly) for (const key of [...crashes.keys()]) if (!entries.has(key)) crashes.delete(key);
  }

  function crashLooping(key: string) {
    const recent = (crashes.get(key) ?? []).filter(at => at > now() - LIVE_CHAT_CRASH_WINDOW_MS);
    crashes.set(key, recent);
    return recent.length >= LIVE_CHAT_CRASH_LIMIT;
  }

  function emitStatus({ scope, runId, status }: { scope: ExecutorScope; runId: string; status: Omit<LiveStatus, 'type'> }) {
    return scope.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'live_chat_status', ...status } } });
  }

  /** Overlapping owner turns queue behind the active one rather than failing; a cancel ends the wait. */
  async function waitForTurn({ scope, key, runId }: { scope: ExecutorScope; key: string; runId: string }) {
    let entry = entries.get(key);
    if (!entry?.active()) return entry;
    let cancelled = false;
    let wake: () => void = () => {};
    const cancel = new Promise<void>(resolve => { wake = resolve; });
    const unsubscribe = scope.lifecycle.onCancelRequested({ runId, listener: () => { cancelled = true; wake(); } });
    try {
      while (entry?.active() && !cancelled) {
        await Promise.race([entry.whenIdle(), cancel]);
        entry = entries.get(key);
      }
    } finally { unsubscribe(); }
    if (cancelled) throw new LiveChatLaunchError('The message was cancelled while it waited for the previous answer.', 'LIVE_CHAT_CANCELLED');
    return entry;
  }

  async function tryReuse({ previous, input, launch, staged }: LiveBinding & { previous: LiveSession }) {
    if (previous.compatible({ launch, input })) {
      const reused = await previous.bind({ input, launch, staged });
      if (reused) return reused;
      // A rejected server replacement is safe to retry only before sending any prompt.
    }
    await previous.stop();
  }

  async function startReserved({ entry, spawn, input, launch, staged }: LiveBinding & { entry: LiveSession; spawn: Spawn }) {
    try {
      if (disposed || entries.get(launch.key) !== entry) throw new LiveChatLaunchError('The chat was closed. Reopen it to reconnect.', 'LIVE_CHAT_CLOSED');
      const { child, ready } = spawn(launch.invocation);
      entry.start({ child, runId: input.runId, release: live.hold() });
      await ready;
      return await entry.bind({ input, launch, staged });
    } catch (error) { await entry.stop(); throw error; }
  }

  async function launchLive({ scope, staged, spawn, chat, adapter, capability }: Admission & {
    chat: LiveChatRunInput; adapter: LiveChatAdapter; capability: LiveChatCapability;
  }): Promise<BoundLiveTurn | undefined> {
    const { input } = staged.prepared.admitted;
    const launch = await adapter.launch({ scope, staged, chat });
    if (!launch) {
      await close({ ...chat, idleOnly: true });
      return;
    }
    const status = { peerTurns: capability.peerTurns, address: launch.name };
    if (crashLooping(launch.key)) {
      await emitStatus({ scope, runId: input.runId, status: { ...status, state: 'unavailable',
        reason: 'The agent stopped unexpectedly three times in ten minutes, so this chat will not stay on. Close and reopen the chat to try again.' } });
      return;
    }
    const previous = await waitForTurn({ scope, key: launch.key, runId: input.runId });
    if (previous) {
      const reused = await tryReuse({ previous, input, launch, staged });
      if (reused) {
        await emitStatus({ scope, runId: input.runId, status: { ...status, state: 'awake' } });
        return reused;
      }
    }
    if (disposed || entries.has(launch.key)) throw new LiveChatLaunchError('The chat changed during launch. Reopen it and send your message again.', 'LIVE_CHAT_CHANGED');
    const { key } = launch;
    const { startupTrace: _trace, ...sessionScope } = scope;
    const entry = adapter.createSession({ scope: sessionScope, chat, address: launch.name, config: launch.config, setOwner: launch.setOwner, live,
      forget: ({ crashed }) => {
        if (entries.get(key) === entry) entries.delete(key);
        live.pool.release(entry);
        if (crashed) crashes.set(key, [...(crashes.get(key) ?? []), now()]);
        void relay?.sleep({ address: launch.name }).catch(() => logger.warn({ message: 'The chat’s peer address could not be marked asleep. Peers may see it as awake until it renews.' }));
      } });
    entries.set(key, entry);
    if (!await live.pool.reserve(entry)) {
      entries.delete(key);
      await emitStatus({ scope, runId: input.runId, status: { ...status, state: 'busy', reason: liveChatPoolFullDetail({ limit: live.pool.limit }) } });
      await scope.lifecycle.emit({ runId: input.runId, input: { event: 'agent', data: { type: 'status',
        label: 'peer_unavailable', detail: liveChatPoolFullDetail({ limit: live.pool.limit }) } } });
      return;
    }
    const bound = await startReserved({ entry, spawn, input, launch, staged });
    if (bound) {
      await relay?.hold({ address: launch.name, chat, state: 'awake' }).catch(() => logger.warn({ message: 'The chat’s peer address could not be marked awake.' }));
      await emitStatus({ scope, runId: input.runId, status: { ...status, state: 'awake' } });
    }
    return bound;
  }

  /** Bind this run to the chat's live process, starting one if needed. Undefined: run one-shot. */
  async function acquire({ scope, staged, spawn }: Admission): Promise<BoundLiveTurn | undefined> {
    const { input, def } = staged.prepared.admitted;
    const chat = liveChatOf(input);
    if (!chat) return;
    if (!isOn(chat)) {
      await close({ ...chat, idleOnly: true });
      return;
    }
    const capability = resolveLiveChatCapability({ def });
    const adapter = adapters[capability.transport];
    if (!adapter) {
      if (relay) await emitStatus({ scope, runId: input.runId, status: { state: 'asleep', peerTurns: capability.peerTurns,
        address: chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id }).name,
        reason: 'This agent does not stay up between turns. Peer messages are saved and read on your next message.' } });
      return;
    }
    return launchLive({ scope, staged, spawn, chat, adapter, capability });
  }

  /**
   * Before an owner turn: hold the chat's peer address (or release it when Always on is off) and
   * prepend any saved peer messages, fenced as untrusted, to the prompt.
   */
  async function preparePrompt({ input }: { input: Pick<AgentExecutorRunInput, 'runId' | 'agentId' | 'cwd' | 'prompt' | 'liveChat' | 'warmChat'> }): Promise<string> {
    const chat = liveChatOf(input);
    if (!relay || !chat) return input.prompt;
    const { name: address } = chatPeerIdentity({ cwd: input.cwd, chat, agentId: input.agentId });
    try {
      if (!isOn(chat)) {
        await relay.release({ address });
        return input.prompt;
      }
      // A newly held address starts asleep; `acquire` marks it awake once a live process is bound.
      if (!relay.has(address)) await relay.hold({ address, chat, state: 'asleep' });
      return (await relay.drain({ address, runId: input.runId })) + input.prompt;
    } catch (error) {
      logger.warn({ message: `Peer messages for this chat could not be read: ${error instanceof Error ? error.message : String(error)}. The message is sent without them.` });
      return input.prompt;
    }
  }

  return { acquire, close, preparePrompt };
}

export type LiveChatRegistry = ReturnType<typeof createLiveChatRegistry>;
