import type { ChildProcess } from 'node:child_process';
import { describeErrorForLog } from '@jini-ai/core';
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
import type { BoundLiveTurn, LiveBinding, LiveChatAdapter, LiveLaunch, LiveSession } from './session.js';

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

/** What one executor's registry holds. The functions below take it so no single closure grows past the size limit. */
interface RegistryState {
  readonly live: ResolvedLiveChats;
  readonly adapters: Partial<Record<LiveChatTransport, LiveChatAdapter>>;
  readonly logger: { warn(input: { message: string }): void };
  readonly now: () => number;
  readonly entries: Map<string, LiveSession>;
  readonly crashes: Map<string, number[]>;
  readonly relay: PeerRelay | undefined;
  disposed: boolean;
}

type CloseInput = { chatId?: string; principalId?: string; idleOnly?: boolean; shutdown?: boolean };

const isOn = (state: RegistryState, chat: LiveChatRunInput) => state.live.allow && chat.alwaysOn !== false;

async function closeChats(state: RegistryState, { chatId, principalId, idleOnly, shutdown }: CloseInput) {
  const { entries, crashes, relay } = state;
  if (shutdown) state.disposed = true;
  await Promise.all(Array.from(entries.values()).filter(entry => matches(entry.chat, { chatId, principalId })
    && (!idleOnly || !entry.active())).map(entry => entry.stop()));
  if (shutdown) await relay?.close();
  else if (!idleOnly) await relay?.releaseWhere({ chatId, principalId });
  if (!idleOnly) for (const key of [...crashes.keys()]) if (!entries.has(key)) crashes.delete(key);
}

function crashLooping(state: RegistryState, key: string) {
  const recent = (state.crashes.get(key) ?? []).filter(at => at > state.now() - LIVE_CHAT_CRASH_WINDOW_MS);
  state.crashes.set(key, recent);
  return recent.length >= LIVE_CHAT_CRASH_LIMIT;
}

function emitStatus({ scope, runId, status }: { scope: ExecutorScope; runId: string; status: Omit<LiveStatus, 'type'> }) {
  return scope.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'live_chat_status', ...status } } });
}

/** Overlapping owner turns queue behind the active one rather than failing; a cancel ends the wait. */
async function waitForTurn({ entries, scope, key, runId }: { entries: Map<string, LiveSession>; scope: ExecutorScope; key: string; runId: string }) {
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

async function startReserved(state: RegistryState, { entry, spawn, input, launch, staged }: LiveBinding & { entry: LiveSession; spawn: Spawn }) {
  try {
    if (state.disposed || state.entries.get(launch.key) !== entry) throw new LiveChatLaunchError('The chat was closed. Reopen it to reconnect.', 'LIVE_CHAT_CLOSED');
    const { child, ready } = spawn(launch.invocation);
    entry.start({ child, runId: input.runId, release: state.live.hold() });
    await ready;
    return await entry.bind({ input, launch, staged });
  } catch (error) { await entry.stop(); throw error; }
}

/** A new session for the chat, entered in the registry; it forgets itself (and counts a crash) when it ends. */
function createEntry(state: RegistryState, { scope, chat, adapter, launch }: {
  scope: ExecutorScope; chat: LiveChatRunInput; adapter: LiveChatAdapter; launch: LiveLaunch;
}) {
  const { entries, crashes, live, relay, logger, now } = state;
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
  return entry;
}

async function reportPoolFull({ scope, runId, status, limit }: { scope: ExecutorScope; runId: string; status: Pick<LiveStatus, 'peerTurns' | 'address'>; limit: number }) {
  const detail = liveChatPoolFullDetail({ limit });
  await emitStatus({ scope, runId, status: { ...status, state: 'busy', reason: detail } });
  await scope.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'peer_unavailable', detail } } });
}

/** Start a process for the chat in a free pool slot. Undefined when the pool is full: run one-shot. */
async function startLive(state: RegistryState, { scope, staged, spawn, chat, adapter, launch, status }: Admission & {
  chat: LiveChatRunInput; adapter: LiveChatAdapter; launch: LiveLaunch; status: Pick<LiveStatus, 'peerTurns' | 'address'>;
}): Promise<BoundLiveTurn | undefined> {
  const { input } = staged.prepared.admitted;
  if (state.disposed || state.entries.has(launch.key)) throw new LiveChatLaunchError('The chat changed during launch. Reopen it and send your message again.', 'LIVE_CHAT_CHANGED');
  const entry = createEntry(state, { scope, chat, adapter, launch });
  if (!await state.live.pool.reserve(entry)) {
    state.entries.delete(launch.key);
    await reportPoolFull({ scope, runId: input.runId, status, limit: state.live.pool.limit });
    return;
  }
  const bound = await startReserved(state, { entry, spawn, input, launch, staged });
  if (bound) {
    await state.relay?.hold({ address: launch.name, chat, state: 'awake' }).catch(() => state.logger.warn({ message: 'The chat’s peer address could not be marked awake.' }));
    await emitStatus({ scope, runId: input.runId, status: { ...status, state: 'awake' } });
  }
  return bound;
}

async function launchLive(state: RegistryState, { scope, staged, spawn, chat, adapter, capability }: Admission & {
  chat: LiveChatRunInput; adapter: LiveChatAdapter; capability: LiveChatCapability;
}): Promise<BoundLiveTurn | undefined> {
  const { input } = staged.prepared.admitted;
  const launch = await adapter.launch({ scope, staged, chat });
  if (!launch) {
    await closeChats(state, { ...chat, idleOnly: true });
    return;
  }
  const status = { peerTurns: capability.peerTurns, address: launch.name };
  if (crashLooping(state, launch.key)) {
    await emitStatus({ scope, runId: input.runId, status: { ...status, state: 'unavailable',
      reason: 'The agent stopped unexpectedly three times in ten minutes, so this chat will not stay on. Close and reopen the chat to try again.' } });
    return;
  }
  const previous = await waitForTurn({ entries: state.entries, scope, key: launch.key, runId: input.runId });
  const reused = previous && await tryReuse({ previous, input, launch, staged });
  if (reused) {
    await emitStatus({ scope, runId: input.runId, status: { ...status, state: 'awake' } });
    return reused;
  }
  return startLive(state, { scope, staged, spawn, chat, adapter, launch, status });
}

/** Bind this run to the chat's live process, starting one if needed. Undefined: run one-shot. */
async function acquire(state: RegistryState, { scope, staged, spawn }: Admission): Promise<BoundLiveTurn | undefined> {
  const { input, def } = staged.prepared.admitted;
  const chat = liveChatOf(input);
  if (!chat) return;
  if (!isOn(state, chat)) {
    await closeChats(state, { ...chat, idleOnly: true });
    return;
  }
  const capability = resolveLiveChatCapability({ def });
  const adapter = state.adapters[capability.transport];
  if (!adapter) {
    if (state.relay) await emitStatus({ scope, runId: input.runId, status: { state: 'asleep', peerTurns: capability.peerTurns,
      address: chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id }).name,
      reason: 'This agent does not stay up between turns. Peer messages are saved and read on your next message.' } });
    return;
  }
  return launchLive(state, { scope, staged, spawn, chat, adapter, capability });
}

/**
 * Before an owner turn: hold the chat's peer address (or release it when Always on is off) and
 * prepend any saved peer messages, fenced as untrusted, to the prompt.
 */
async function preparePrompt(state: RegistryState, { input }: { input: Pick<AgentExecutorRunInput, 'runId' | 'agentId' | 'cwd' | 'prompt' | 'liveChat' | 'warmChat'> }): Promise<string> {
  const { relay } = state;
  const chat = liveChatOf(input);
  if (!relay || !chat) return input.prompt;
  const { name: address } = chatPeerIdentity({ cwd: input.cwd, chat, agentId: input.agentId });
  try {
    if (!isOn(state, chat)) {
      await relay.release({ address });
      return input.prompt;
    }
    // A newly held address starts asleep; `acquire` marks it awake once a live process is bound.
    if (!relay.has(address)) await relay.hold({ address, chat, state: 'asleep' });
    return (await relay.drain({ address, runId: input.runId })) + input.prompt;
  } catch (error) {
    state.logger.warn({ message: `Peer messages for this chat could not be read (${describeErrorForLog({ err: error })}). The message is sent without them.` });
    return input.prompt;
  }
}

/**
 * Keeps each chat's agent process up between owner turns, for runtimes with a live transport, and
 * relays the local peer mailbox into every chat's next owner turn. One registry per executor.
 */
export function createLiveChatRegistry(live: ResolvedLiveChats, { adapters = DEFAULT_ADAPTERS, logger, now = Date.now }: {
  adapters?: Partial<Record<LiveChatTransport, LiveChatAdapter>>; logger: { warn(input: { message: string }): void }; now?: () => number;
}) {
  const state: RegistryState = { live, adapters, logger, now, entries: new Map(), crashes: new Map(), disposed: false,
    relay: live.inbox ? createPeerRelay({ live, inbox: live.inbox, logger, now }) : undefined };
  return {
    acquire: (input: Admission) => acquire(state, input),
    close: (input: CloseInput) => closeChats(state, input),
    preparePrompt: (input: Parameters<typeof preparePrompt>[1]) => preparePrompt(state, input),
  };
}

export type LiveChatRegistry = ReturnType<typeof createLiveChatRegistry>;
