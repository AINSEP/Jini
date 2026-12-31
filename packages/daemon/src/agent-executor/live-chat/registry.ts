import { describeErrorForLog } from '@jini-ai/core';
import { resolveLiveChatCapability, type LiveChatCapability, type LiveChatTransport, type RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { RunAgentPayload } from '@jini-ai/protocol';
import type { AgentExecutorRunInput } from '../contracts.js';
import type { ExecutorScope, StagedLaunch } from '../launch.js';
import { streamSessionAdapter } from './adapters/stream-session.js';
import { cancellation, sessionBinding, liveEnvironment, type Spawn } from './binding.js';
import { launchFailureCause, watchLaunch } from './delete-card-cause.js';
import { legacyLiveChatBusyMessage, LiveChatLaunchError, toWarmChatError } from './errors.js';
import { effectiveLaunchSelection } from './effective-selection.js';
import { chatPeerIdentity, legacyPeerName, type LiveChatIdentity } from './identity.js';
import type { ResolvedLiveChats } from './options.js';
import { createPeerRelay, type PeerRelay } from './peer-relay.js';
import { liveChatPoolFullDetail } from './pool.js';
import { holdScratchCleanup } from './scratch-hold.js';
import type { BoundLiveTurn, LiveBinding, LiveChatAdapter, LiveLaunch, LiveSession } from './session.js';
import { startSingleTurn, takesSingleTurn, turnChat } from './single-turn.js';

/** Trusted host identity for one chat run, plus the chat's resolved "Always on" value. */
export interface LiveChatRunInput extends LiveChatIdentity {
  /** The resolved setting (see `resolveAlwaysOn`). Absent means on. */
  readonly alwaysOn?: boolean;
}

/** Three unexpected exits inside ten minutes stop a chat from keeping a process until it is closed. */
export const LIVE_CHAT_CRASH_LIMIT = 3;
export const LIVE_CHAT_CRASH_WINDOW_MS = 10 * 60_000;
const MAX_CRASH_HISTORIES = 4096;

function adapterFor(state: RegistryState, def: RuntimeAgentDef, transport: LiveChatTransport) {
  // Explicit adapters define the full registry, including transports the host chooses to leave disabled.
  if (state.adapters) return state.adapters[transport];
  return state.supportsLiveWire?.(def) ? streamSessionAdapter : undefined;
}

type Admission = { scope: ExecutorScope; staged: StagedLaunch; spawn: Spawn;
  /** Told in plain words why a single turn got no live session. */
  refuse?: (cause: string) => void };
type Refuse = NonNullable<Admission['refuse']>;
type LiveStatus = Extract<RunAgentPayload, { type: 'live_chat_status' }>;

/** The run's live-chat identity: `liveChat`, or the deprecated `warmChat` with `siteName` as the label. */
export function liveChatOf(input: Pick<AgentExecutorRunInput, 'liveChat' | 'warmChat'>): LiveChatRunInput | undefined {
  // An explicit identity (including the legacy alias) takes precedence. Hosted executors must
  // supply their own principal, even when the run has a session id.
  // Without a stable id, sharing a process could mix unrelated runs in the same directory.
  if (input.liveChat !== undefined) return input.liveChat || undefined;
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
  readonly adapters: Partial<Record<LiveChatTransport, LiveChatAdapter>> | undefined;
  readonly supportsLiveWire: ((def: RuntimeAgentDef) => boolean) | undefined;
  readonly logger: { warn(input: { message: string }): void };
  readonly now: () => number;
  readonly entries: Map<string, LiveSession>;
  /** Per process key: the tail of the owner turns waiting to bind (see `joinTurnQueue`). */
  readonly turns: Map<string, Promise<void>>;
  readonly crashes: Map<string, number[]>;
  readonly unsupportedRuntimes: Set<string>;
  readonly relay: PeerRelay | undefined;
  principal?: string;
  locked?: Promise<void>;
  disposed: boolean;
}

type CloseInput = { chatId?: string; principalId?: string; idleOnly?: boolean; afterTurn?: boolean; shutdown?: boolean };

const isOn = (state: RegistryState, chat: LiveChatRunInput) => !state.locked && !state.live.multiPrincipal && state.live.allow && chat.alwaysOn !== false;

function retireAfterTurn(state: RegistryState, entry: LiveSession): Promise<void> {
  const active = entry.active();
  const ready = active ? entry.whenIdle() : Promise.resolve();
  const retired = ready.then(() => entry.stop()).catch(() => {
    // The setting is already stored. A later launch still compares its policy before reuse.
    state.logger.warn({ message: 'CLI_ISOLATION_LIVE_RETIRE_FAILED: Could not retire the previous live chat process.' });
  });
  // A settings tool must be able to reply on an active session before retirement.
  return active ? Promise.resolve() : retired;
}

/** Retire one key's process once no turn is launching on it or running in it. */
function retireOnLock(state: RegistryState, key: string): Promise<void> {
  const retire = () => {
    // Looked up late: a turn that was launching may have replaced the process.
    const entry = state.entries.get(key);
    return entry ? retireAfterTurn(state, entry) : Promise.resolve();
  };
  const launching = state.turns.get(key);
  if (!launching) return retire();
  void launching.then(retire);
  return Promise.resolve();
}

/**
 * A second principal turns Always on off. Peer mail closes at once; admitted turns finish and their
 * processes stop afterwards. Unlike shutdown, nothing waits for or interrupts a running turn.
 */
async function lockChats(state: RegistryState) {
  const keys = new Set(state.entries.keys());
  for (const key of state.turns.keys()) keys.add(key);
  await Promise.all(Array.from(keys, key => retireOnLock(state, key)));
  await releaseClosedChats(state, { shutdown: true });
}

/** Shutdown closes the relay and inbox; a full close releases the matching peer addresses. */
async function releaseClosedChats({ relay, live }: RegistryState, { chatId, principalId, idleOnly, afterTurn, shutdown }: CloseInput) {
  if (shutdown) {
    try { await relay?.close(); } finally { live.closeInbox?.(); }
  }
  else if (!idleOnly && !afterTurn) await relay?.releaseWhere({ chatId, principalId });
}

async function closeChats(state: RegistryState, input: CloseInput) {
  const { chatId, principalId, idleOnly, afterTurn, shutdown } = input;
  const { entries, crashes } = state;
  if (shutdown) state.disposed = true;
  await Promise.all(Array.from(entries.values()).filter(entry => matches(entry.chat, { chatId, principalId })
    && (!idleOnly || !entry.active())).map(entry => afterTurn ? retireAfterTurn(state, entry) : entry.stop()));
  await releaseClosedChats(state, input);
  if (!idleOnly) for (const key of [...crashes.keys()]) if (!entries.has(key)) crashes.delete(key);
}

function crashLooping(state: RegistryState, key: string) {
  const cutoff = state.now() - LIVE_CHAT_CRASH_WINDOW_MS;
  const recent = (state.crashes.get(key) ?? []).filter(at => at > cutoff);
  if (recent.length === 0) state.crashes.delete(key);
  return recent.length >= LIVE_CHAT_CRASH_LIMIT;
}

function recordCrash(state: RegistryState, key: string) {
  const { crashes } = state;
  const now = state.now();
  const cutoff = now - LIVE_CHAT_CRASH_WINDOW_MS;
  // Histories are ordered by their most recent crash.
  for (const [oldestKey, times] of crashes) {
    if (times[times.length - 1]! > cutoff) break;
    crashes.delete(oldestKey);
  }
  const recent = (crashes.get(key) ?? []).filter(at => at > cutoff);
  crashes.delete(key);
  if (crashes.size >= MAX_CRASH_HISTORIES) crashes.delete(crashes.keys().next().value!);
  crashes.set(key, [...recent, now].slice(-LIVE_CHAT_CRASH_LIMIT));
}

function awakeStatus({ status, launch, input, transport }: {
  status: Pick<LiveStatus, 'peerTurns' | 'address'>; launch: LiveLaunch; input: AgentExecutorRunInput; transport: LiveChatTransport;
}) {
  // ACP selects the model and effort over its protocol, so its argv does not show what is applied.
  const selection = effectiveLaunchSelection({ args: launch.invocation.args ?? [], model: input.model, reasoning: input.reasoning },
    { fromArgv: transport !== 'acp' });
  return { ...status, ...selection, state: 'awake' as const };
}

function emitStatus({ scope, runId, status }: { scope: ExecutorScope; runId: string; status: Omit<LiveStatus, 'type'> }) {
  return scope.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'live_chat_status', ...status } } });
}

async function publishBoundStatus({ scope, runId, status, session }: {
  scope: ExecutorScope; runId: string; status: Omit<LiveStatus, 'type'>; session: LiveSession;
}) {
  try {
    await emitStatus({ scope, runId, status });
  } catch (error) {
    // The caller never receives this bound turn if its status cannot be published.
    await session.stop().catch((cause: unknown) => {
      scope.logger.warn({ message: `Could not stop the unpublished live session: ${describeErrorForLog({ err: cause })}` });
    });
    throw error;
  }
}

/**
 * Join the chat's turn queue. `ready` (absent for the first turn) settles once every earlier turn has
 * bound or given up; `release` lets the next one through. Held across the wait and the bind, so two
 * queued turns woken by the same answer never bind one process.
 */
function joinTurnQueue(turns: Map<string, Promise<void>>, key: string) {
  const ready = turns.get(key);
  let done: () => void = () => {};
  const mine = new Promise<void>(resolve => { done = resolve; });
  const tail = ready ? ready.then(() => mine) : mine;
  turns.set(key, tail);
  // A cancelled waiter may release before its predecessor has bound the process.
  void tail.then(() => { if (turns.get(key) === tail) turns.delete(key); });
  return { ready, release: done };
}

/**
 * Overlapping owner turns queue behind the active one rather than failing; a cancel ends the wait.
 * @returns the chat's session (if any) with this turn holding the queue: call `release` once it is bound.
 */
async function waitForTurn(state: RegistryState, { scope, key, runId }: { scope: ExecutorScope; key: string; runId: string }) {
  const turn = joinTurnQueue(state.turns, key);
  const cancel = cancellation(scope, runId);
  try {
    if (turn.ready) await Promise.race([turn.ready, cancel.signal]);
    let entry = state.entries.get(key);
    while (entry?.active() && !cancel.cancelled()) {
      await Promise.race([entry.whenIdle(), cancel.signal]);
      entry = state.entries.get(key);
    }
    if (cancel.cancelled()) throw new LiveChatLaunchError('The message was cancelled while it waited for the previous answer.', 'LIVE_CHAT_CANCELLED');
    return { entry, release: turn.release };
  } catch (error) {
    turn.release();
    throw error;
  } finally { cancel.unsubscribe(); }
}

/** The legacy warm-chat option reports a busy error as soon as another owner turn starts waiting. */
function refuseOverlap(state: RegistryState, key: string) {
  if (state.turns.has(key) || state.entries.get(key)?.active()) {
    throw new LiveChatLaunchError(legacyLiveChatBusyMessage, 'LIVE_CHAT_BUSY');
  }
}

async function tryReuse({ previous, input, launch, staged }: LiveBinding & { previous: LiveSession }) {
  if (previous.compatible({ launch, input })) {
    const reused = await previous.bind({ input, launch, staged });
    if (reused) return reused;
    // A rejected server replacement is safe to retry only before sending any prompt.
  }
  await previous.stop();
}

async function startReserved(state: RegistryState, { entry, spawn, input, launch, staged, stagedLaunch }: LiveBinding & { entry: LiveSession; spawn: Spawn; stagedLaunch: StagedLaunch }) {
  try {
    const env = await liveEnvironment(entry, stagedLaunch, { input, launch, staged });
    if (state.disposed || state.entries.get(launch.key) !== entry) throw new LiveChatLaunchError('The chat was closed. Reopen it to reconnect.', 'LIVE_CHAT_CLOSED');
    const { child, ready } = spawn(launch.invocation, env);
    entry.start({ child, runId: input.runId, release: state.live.hold() });
    await ready;
    return await entry.bind({ input, launch, staged });
  } catch (error) { await entry.stop(); throw error; }
}

/** A new session for the chat, entered in the registry; it forgets itself (and counts a crash) when it ends. */
function createEntry(state: RegistryState, { scope, chat, adapter, launch }: {
  scope: ExecutorScope; chat: LiveChatRunInput; adapter: LiveChatAdapter; launch: LiveLaunch;
}) {
  const { entries, live, relay, logger } = state;
  const { key } = launch;
  const { startupTrace: _trace, ...sessionScope } = scope;
  const entry = adapter.createSession({ scope: sessionScope, chat, address: launch.name, config: launch.config, setOwner: launch.setOwner, live,
    createSession: launch.createSession,
    forget: ({ crashed }) => {
      if (entries.get(key) === entry) entries.delete(key);
      live.pool.release(entry);
      if (crashed && !state.disposed) recordCrash(state, key);
      if (!state.disposed) void relay?.sleep({ address: launch.name }).catch(() => logger.warn({ message: 'The chat’s peer address could not be marked asleep. Peers may see it as awake until it renews.' }));
    } });
  entries.set(key, entry);
  return entry;
}

async function reportPoolFull({ scope, runId, status, limit }: { scope: ExecutorScope; runId: string; status: Pick<LiveStatus, 'peerTurns' | 'address'>; limit: number }) {
  const detail = liveChatPoolFullDetail({ limit });
  await emitStatus({ scope, runId, status: { ...status, state: 'busy', reason: detail } });
  await scope.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'peer_unavailable', detail } } });
}

/**
 * Whether a failed start can run one-shot instead. No prompt has been sent at this point. A refusal
 * (busy, cancelled, closed, tool permissions) still fails the run, and so does the legacy option.
 */
function fallsBackOneShot(state: RegistryState, { scope, runId, error }: { scope: ExecutorScope; runId: string; error: unknown }): boolean {
  if (state.live.legacy || (error instanceof LiveChatLaunchError && error.code !== 'LIVE_CHAT_LAUNCH_FAILED')) return false;
  const cancel = cancellation(scope, runId);
  cancel.unsubscribe();
  return !cancel.cancelled();
}

async function reportStartFailure({ scope, runId, status, error }: { scope: ExecutorScope; runId: string; status: Pick<LiveStatus, 'peerTurns' | 'address'>; error: unknown }) {
  const cause = error instanceof Error ? error.message : String(error);
  const detail = `The agent could not stay on for this chat, so this message runs on its own: ${cause} (LIVE_CHAT_LAUNCH_FAILED)`;
  await emitStatus({ scope, runId, status: { ...status, state: 'unavailable', reason: detail } });
  await scope.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'live_chat_unavailable', detail } } });
}

/** Start a process for the chat in a free pool slot. Undefined when the pool is full or the process
 *  did not start: run one-shot. */
async function startLive(state: RegistryState, { scope, staged, spawn, refuse, chat, adapter, launch, status, transport }: Admission & { refuse: Refuse;
  chat: LiveChatRunInput; adapter: LiveChatAdapter; launch: LiveLaunch; status: Pick<LiveStatus, 'peerTurns' | 'address'>;
  transport: LiveChatTransport;
}): Promise<BoundLiveTurn | undefined> {
  const { input } = staged.prepared.admitted;
  if (state.disposed || state.entries.has(launch.key)) throw new LiveChatLaunchError('The chat changed during launch. Reopen it and send your message again.', 'LIVE_CHAT_CHANGED');
  const scratch = holdScratchCleanup(scope, input.runId);
  const entry = createEntry(state, { scope: scratch.scope, chat, adapter, launch });
  if (!await state.live.pool.reserve(entry)) {
    state.entries.delete(launch.key);
    await reportPoolFull({ scope, runId: input.runId, status, limit: state.live.pool.limit });
    refuse('the limit of live chat processes is reached');
    return;
  }
  let bound: BoundLiveTurn | undefined;
  const watch = watchLaunch(spawn);
  try {
    bound = await startReserved(state, { entry, spawn: watch.spawn, stagedLaunch: staged, ...sessionBinding({ scope, input, launch, staged }) });
    watch.release();
  } catch (cause) {
    // A CLI that rejects a flag exits during the handshake, which otherwise reads as a refused hook.
    const rejected = watch.rejectedFlag() !== undefined;
    const error = rejected ? new LiveChatLaunchError(launchFailureCause({ watch, error: cause }), 'LIVE_CHAT_LAUNCH_FAILED') : cause;
    if (!rejected && !fallsBackOneShot(state, { scope, runId: input.runId, error })) {
      await scratch.settle();
      throw error;
    }
    scratch.handBack();
    await reportStartFailure({ scope, runId: input.runId, status, error });
    refuse(launchFailureCause({ watch, error }));
    return;
  }
  if (!bound) {
    scratch.handBack();
    refuse('the live session did not accept this answer');
  } else {
    await scratch.settle();
    await state.relay?.hold({ address: launch.name, chat, state: 'awake', aliases: [legacyPeerName(launch)] }).catch(() => state.logger.warn({ message: 'The chat’s peer address could not be marked awake.' }));
    await publishBoundStatus({ scope, runId: input.runId, session: entry, status: awakeStatus({ status, launch, input, transport }) });
  }
  return bound;
}

async function launchLive(state: RegistryState, { scope, staged, spawn, refuse, chat, adapter, capability }: Admission & { refuse: Refuse;
  chat: LiveChatRunInput; adapter: LiveChatAdapter; capability: LiveChatCapability;
}): Promise<BoundLiveTurn | undefined> {
  const { input } = staged.prepared.admitted;
  const launch = await adapter.launch({ scope, staged, chat, refuse });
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
  if (state.live.legacy) refuseOverlap(state, launch.key);
  const { entry: previous, release } = await waitForTurn(state, { scope, key: launch.key, runId: input.runId });
  try {
    // Always on was locked while this turn launched or queued: run it one-shot.
    if (state.locked) return void await previous?.stop();
    const reused = previous && await tryReuse({ previous, ...sessionBinding({ scope, input, launch, staged }) });
    if (reused) {
      await publishBoundStatus({ scope, runId: input.runId, session: previous, status: awakeStatus({ status, launch, input, transport: capability.transport }) });
      return reused;
    }
    return await startLive(state, { scope, staged, spawn, refuse, chat, adapter, launch, status, transport: capability.transport });
  } finally { release(); }
}

/** Bind this run to the chat's live process, starting one if needed. Undefined: run one-shot. */
function warnUnsupportedRuntime(state: RegistryState, { id, reason: guidance }: { id: string; reason: string }): void {
  // A missing adapter falls through to the ordinary launcher on every turn; log it only once per executor.
  if (state.unsupportedRuntimes.has(id)) return;
  state.unsupportedRuntimes.add(id);
  // The reason is fixed adapter guidance supplied by the call sites.
  state.logger.warn({ message: `LIVE_CHAT_UNSUPPORTED:${id} ${guidance}` });
}

async function acquire(state: RegistryState, { scope, staged, spawn, refuse = () => {} }: Admission): Promise<BoundLiveTurn | undefined> {
  const { input, def } = staged.prepared.admitted;
  const chat = liveChatOf(input);
  if (!chat) return;
  if (state.locked) return state.locked.then(() => undefined);
  if (!isOn(state, chat)) {
    await closeChats(state, { ...chat, idleOnly: true });
    return;
  }
  const capability = resolveLiveChatCapability({ def });
  const adapter = adapterFor(state, def, capability.transport);
  if (!adapter) {
    warnUnsupportedRuntime(state, { id: def.id, reason: `No live chat adapter is available for ${def.id}. Each turn starts its own CLI process.` });
    if (state.relay) await emitStatus({ scope, runId: input.runId, status: { state: 'asleep', peerTurns: capability.peerTurns,
      address: chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id }).name,
      reason: 'This agent runs one turn at a time and does not receive local peer mail.' } });
    return;
  }
  return launchLive(state, { scope, staged, spawn, refuse, chat, adapter, capability });
}

/** A live session for this run alone, so it can ask before personal tool calls. Undefined: run one-shot. */
async function singleTurn(state: RegistryState, { scope, staged, spawn, refuse }: Admission): Promise<BoundLiveTurn | undefined> {
  const { input, def } = staged.prepared.admitted;
  if (state.disposed) return void refuse?.('the assistant is shutting down');
  if (!takesSingleTurn({ scope, def })) return void refuse?.('this agent has no live session that can ask first');
  const adapter = adapterFor(state, def, resolveLiveChatCapability({ def }).transport);
  if (!adapter) return void refuse?.('no live session adapter is available for this agent');
  const chat = liveChatOf(input) ?? turnChat({ input, multiPrincipal: state.live.multiPrincipal });
  return startSingleTurn({ live: state.live, adapter, chat, scope, staged, spawn, ...(refuse ? { refuse } : {}) });
}

/**
 * Before an owner turn: hold the chat's peer address (or release it when Always on is off) and
 * prepend any saved peer messages, fenced as untrusted, to the prompt.
 */
async function preparePrompt(state: RegistryState, { input, def }: {
  def: RuntimeAgentDef;
  input: Pick<AgentExecutorRunInput, 'runId' | 'agentId' | 'cwd' | 'prompt' | 'liveChat' | 'warmChat'>;
}): Promise<string> {
  const { relay } = state;
  const chat = liveChatOf(input);
  if (!chat) return input.prompt;
  notePrincipal(state, chat);
  if (!relay || state.locked) {
    await state.locked;
    return input.prompt;
  }
  const identity = chatPeerIdentity({ cwd: input.cwd, chat, agentId: input.agentId });
  const address = identity.name;
  try {
    if (!isOn(state, chat) || !adapterFor(state, def, resolveLiveChatCapability({ def }).transport)) {
      await relay.release({ address });
      return input.prompt;
    }
    // A newly held address starts asleep; `acquire` marks it awake once a live process is bound.
    if (!relay.has(address)) await relay.hold({ address, chat, state: 'asleep', aliases: [legacyPeerName(identity)] });
    return (await relay.drain({ address, runId: input.runId })) + input.prompt;
  } catch (error) {
    state.logger.warn({ message: `Peer messages for this chat could not be read (${describeErrorForLog({ err: error })}). The message is sent without them.` });
    return input.prompt;
  }
}

/** Lock before the first mailbox read, even if this particular chat has opted out. */
function notePrincipal(state: RegistryState, chat: LiveChatRunInput) {
  if (!state.live.allow || state.live.multiPrincipal || state.locked) return;
  state.principal ??= chat.principalId;
  if (state.principal === chat.principalId) return;
  state.logger.warn({ message: 'Always on disabled after seeing a second principal. Set liveChats.multiPrincipal on hosted daemons.' });
  state.locked = lockChats(state);
}

/** The chat whose stable attachment folder this turn uses; undefined when it gets no live process. */
function attachmentsKey(state: RegistryState, { input, def }: { input: Pick<AgentExecutorRunInput, 'cwd' | 'agentId' | 'liveChat' | 'warmChat'>; def: RuntimeAgentDef }) {
  const chat = liveChatOf(input);
  if (!chat || state.live.legacy || state.locked || !isOn(state, chat)) return;
  if (!adapterFor(state, def, resolveLiveChatCapability({ def }).transport)) return;
  return chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id }).key;
}

/**
 * Keeps each chat's agent process up between owner turns, for runtimes with a live transport, and
 * relays the local peer mailbox into each eligible chat's next owner turn. One registry per executor.
 */
export function createLiveChatRegistry(live: ResolvedLiveChats, { adapters, supportsLiveWire, logger, now = Date.now }: {
  adapters?: Partial<Record<LiveChatTransport, LiveChatAdapter>>; supportsLiveWire?: (def: RuntimeAgentDef) => boolean; logger: { warn(input: { message: string }): void }; now?: () => number;
}) {
  const state: RegistryState = { live, adapters, supportsLiveWire, logger, now, entries: new Map(), turns: new Map(), crashes: new Map(), unsupportedRuntimes: new Set(), disposed: false,
    relay: live.allow && !live.multiPrincipal && live.inbox ? createPeerRelay({ live, inbox: live.inbox, logger, now }) : undefined };
  return {
    reportExternalDriver: (input: AgentExecutorRunInput) => {
      const chat = liveChatOf(input);
      // External drivers bypass CLI spawn and therefore never acquire a registry slot.
      if (chat && isOn(state, chat)) warnUnsupportedRuntime(state, {
        id: input.agentId, reason: 'The external driver exposes individual turns over HTTP and does not supply a reusable CLI process.',
      });
    },
    enabled: (chat: LiveChatRunInput) => !state.disposed && isOn(state, chat),
    attachmentsKey: (input: Parameters<typeof attachmentsKey>[1]) => attachmentsKey(state, input),
    acquire: (input: Admission) => {
      const chat = liveChatOf(input.staged.prepared.admitted.input);
      if (chat) notePrincipal(state, chat);
      const bound = acquire(state, input);
      return live.legacy ? bound.catch(error => { throw toWarmChatError(error); }) : bound;
    },
    singleTurn: (input: Admission) => singleTurn(state, input),
    close: (input: CloseInput) => closeChats(state, input),
    preparePrompt: (input: Parameters<typeof preparePrompt>[1]) => preparePrompt(state, input),
    /** After a run: `delivered` once its prompt reached the agent, so its peer messages are not offered again. */
    settlePrompt: (input: { runId: string; delivered: boolean }) => state.relay?.settle(input),
  };
}

export type LiveChatRegistry = ReturnType<typeof createLiveChatRegistry>;
