import { useChatObserver } from './context.js';
import type { ObservedChatPane } from '@jini-ai/core/contracts/site/chat-core';
import { observedRunHandlers, createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
/**
 * @module useRunStream
 *
 * Owns the current `runId`, streaming flag, accumulated `AgentEvent[]`,
 * error/terminal state, and the ephemeral tool-input-delta buffer (keyed by
 * tool id) for a single active run. Calls `transport.startRun`/
 * `reattachRun`/`stopRun` — never touches `fetch`/`EventSource` itself; the
 * `ChatTransport` port (see `packages/chat/src/core/transport.ts`) is the only I/O this hook
 * performs. Per `ADS-memory/reports/jini-port/recon/r4b-webui-design.md` §4's hook table.
 *
 * This hook IS the "single-instance orchestrator" the §4 accumulating-
 * subscription rule refers to: it owns the one active browser-side
 * subscription for whichever run it is currently attached to. Each
 * start/reattach bumps a generation counter; handlers from a superseded
 * generation are ignored, so a slow/duplicate callback from an aborted
 * subscription can never clobber a newer one's state (a plain `runId`
 * comparison can't do this — `start()`'s handlers must exist before the
 * transport's promise resolves with the real id).
 */
import { normalizeOperationError } from './useLatestOperation.js';
import { applyRunCheckpoint } from './run-stream-checkpoint.js';
import { createAwaitableRunCancellation, createRunAcceptance } from './await-run-cancellation.js';
import { mergeRunEvents } from '../../core/durable-projection.js';
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ChatMessage, ChatTransport, DuplicateRunSettlement, RunHandlers, StartRunInput, TurnTerminalEvent } from '../../core/index.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

export type RunStreamStatus = 'idle' | 'streaming' | 'done' | 'error' | 'canceled' | 'duplicate';

export interface RunStreamState {
  runId: string | null;
  status: RunStreamStatus;
  events: AgentEvent[];
  error: Error | null;
  endedAt?: number;
  /** Ephemeral live tool-input fragments, keyed by tool-use id. Never persisted. */
  toolInputDeltas: Record<string, string>;
}

export type StartRunOptions = Omit<StartRunInput, 'signal' | 'cancelSignal'>;

export interface UseRunStreamResult extends RunStreamState {
  /** True while `status === 'streaming'`. Convenience for render conditions. */
  isStreaming: boolean;
  /** Null means no new run, including duplicate acknowledgement (status: duplicate). */
  start: (input: StartRunOptions) => Promise<{ runId: string } | null>;
  /** Resume listening to an already-started run (reconnect/replay), optionally seeded with its persisted events. */
  reattach: (runId: string, initialEvents?: AgentEvent[]) => Promise<void>;
  /** Aborts the current browser-side subscription AND asks the transport to stop the run host-side. */
  cancel: () => void;
  /** Stops the current run and awaits transport acknowledgement and any authoritative terminal status. */
  cancelAndWait: () => Promise<void>;
  /** Synchronous receipt for a Send now reservation settling before React commits. */
  getTerminalOutcome?: () => TurnTerminalEvent | null;
  /** Clears all state back to `idle` without touching the transport (e.g. moving to a fresh turn). */
  reset: () => void;
}

/**
 * Fire-and-forget teardown call to `transport.stopRun`. Invokes it synchronously, then observes
 * a synchronous throw or async rejection without leaving it unhandled — under Node's default
 * `--unhandled-rejections=throw` a rejecting transport would otherwise crash the process, and in
 * the browser it is a silent, undiagnosable console error. Neither call site awaits the result
 * or calls `setState`, so there is nothing here that could touch state after unmount.
 */
function runStopRunHostEffect({ effectName, transport, runId }: { effectName: string; transport: ChatTransport; runId: string }, { report }: { report?: Pick<Logger, 'error'> | undefined } = {}) {
  const reportFailure = (error: unknown) => {
    const { report: logger = createConsoleLogger({ prefix: '' }) } = { report };
    logger.error({ message: `[@jini-ai/chat] useRunStream ${effectName} host effect failed:` }, { error });
  };
  let result: Promise<void>;
  try {
    result = transport.stopRun(runId);
  } catch (error) {
    reportFailure(error);
    return;
  }
  void result.catch(reportFailure);
}

const INITIAL_STATE: RunStreamState = {
  runId: null,
  status: 'idle',
  events: [],
  error: null,
  toolInputDeltas: {},
};

export interface UseRunStreamOptions {
  pane?: ObservedChatPane | undefined;
  conversationId?: string | null | undefined;
  report?: Pick<Logger, 'error'> | undefined;
  cancellationTimeoutMs?: number;
  onDuplicate?: (settlement: DuplicateRunSettlement) => void;
}

interface RunStreamRefs {
  acceptance: ReturnType<typeof createRunAcceptance> | null;
  awaitCancellation: (() => Promise<void>) | null;
  canceling: Promise<void> | null;
  finishCancellation: (() => void) | null;
  terminalOutcome: TurnTerminalEvent | null;
  runId: string | null;
  subscriptionAbort: AbortController | null;
  cancelAbort: AbortController | null;
  generation: number;
  canceledGenerations: Set<number>;
  localFailures: WeakSet<AgentEvent>;
}
interface RunStreamSession extends UseRunStreamOptions {
  transport: ChatTransport;
  observer: ReturnType<typeof useChatObserver>;
  refs: RunStreamRefs;
  setState: Dispatch<SetStateAction<RunStreamState>>;
}

export function useRunStream({ transport }: { transport: ChatTransport }, options: UseRunStreamOptions = {}): UseRunStreamResult {
  const [state, setState] = useState<RunStreamState>(INITIAL_STATE);
  // Mutable ownership must be visible before React commits acceptance or a checkpoint.
  const refs = useRef<RunStreamRefs>({ acceptance: null, awaitCancellation: null, canceling: null, finishCancellation: null, terminalOutcome: null,
    runId: null, subscriptionAbort: null, cancelAbort: null, generation: 0, canceledGenerations: new Set<number>(), localFailures: new WeakSet<AgentEvent>() }).current;
  const observer = useChatObserver();
  const session: RunStreamSession = { observer, transport, refs, setState, ...options };
  useEffect(() => () => { refs.generation += 1; teardownSubscription({ refs }); }, []);
  const start = useCallback((input: StartRunOptions) => startRun({ session, input }),
    [transport, options.report, options.cancellationTimeoutMs, options.onDuplicate, options.pane, options.conversationId, observer]);
  const reattach = useCallback((runId: string, initialEvents: AgentEvent[] = []) => reattachRun({ session, runId, initialEvents }),
    [transport, options.cancellationTimeoutMs, options.onDuplicate, options.pane, options.conversationId, observer]);
  const cancel = useCallback(() => cancelRun({ session }), [transport, options.report]);
  // These operations use the shared ownership refs, including the latest start's wait function.
  const cancelAndWait = useCallback(() => cancelRunAndWait({ session }), []);
  const reset = useCallback(() => resetRunStream({ session }), []);
  const getTerminalOutcome = useCallback(() => refs.terminalOutcome, []);
  return { ...state, isStreaming: state.status === 'streaming', start, reattach, cancel, cancelAndWait, getTerminalOutcome, reset };
}

function teardownSubscription({ refs }: { refs: RunStreamRefs }, _options = {}): void {
  refs.subscriptionAbort?.abort();
  refs.subscriptionAbort = null;
  refs.cancelAbort = null;
}

function makeHandlers({ session, generation }: { session: RunStreamSession; generation: number },
  { attemptId, conversationId }: { attemptId?: string | undefined; conversationId?: string | null | undefined } = {}) {
  const { refs, setState } = session;
  const outcome = { duplicate: false, terminal: false };
  const isStale = () => refs.generation !== generation || outcome.duplicate || outcome.terminal;
  const onTerminal = (event: TurnTerminalEvent) => {
    if (isStale() || (event.runId && refs.runId && event.runId !== refs.runId)) return;
    outcome.terminal = true;
    settleTerminalRun({ session, event });
  };
  const handlers: RunHandlers = {
    onTerminal,
    onDuplicate: () => {
      if (isStale()) return;
      outcome.duplicate = true;
      settleDuplicateRun({ session }, attemptId === undefined ? {} : { attemptId });
    },
    onCheckpoint: message => {
      if (isStale()) return;
      acceptRunCheckpoint({ session, message });
      if (message.runStatus === 'succeeded' || message.runStatus === 'failed' || message.runStatus === 'canceled') {
        onTerminal({ status: message.runStatus, events: message.events ?? [], endedAt: message.endedAt });
      }
    },
    onEvent: ev => {
      if (isStale()) return;
      setState(previous => ({ ...previous,
        status: previous.error ? 'error' : 'streaming',
        events: appendLiveEvent({ events: previous.events, event: ev }),
      }));
    },
    onToolInputDelta: (id, _name, delta) => {
      if (isStale()) return;
      setState(previous => ({ ...previous, toolInputDeltas: { ...previous.toolInputDeltas, [id]: (previous.toolInputDeltas[id] ?? '') + delta } }));
    },
    onError: err => {
      if (isStale()) return;
      const notice: AgentEvent = { kind: 'status', code: 'run_terminal', label: err.message };
      refs.localFailures.add(notice);
      setState(previous => ({ ...previous, status: 'error', error: err, events: [...previous.events, notice] }));
    },
    onDone: finalEvents => {
      if (isStale()) return;
      outcome.terminal = true;
      // Delivery completion is not the canonical terminal receipt. An already pending Stop
      // must still settle before a queued send can take ownership of the next run.
      refs.awaitCancellation = null;
      setState(previous => ({ ...previous, status: previous.status === 'error' || previous.status === 'canceled' ? previous.status : 'done', events: mergeRunEvents({ saved: previous.events, incoming: finalEvents }, {}) }));
    },
  };
  const sink = session.observer?.start({
    pane: session.pane, attemptId, conversationId: conversationId ?? session.conversationId,
    signal: refs.subscriptionAbort!.signal,
    fetchStatus: id => session.transport.fetchRunStatus(id),
    stop: async () => {
      if (refs.generation !== generation) throw new Error('Run detached');
      await cancelRunAndWait({ session });
    },
  });
  return { sink, handlers: sink ? observedRunHandlers<ChatMessage>({ sink, runId: () => refs.runId }, { target: handlers }) : handlers, isDuplicate: () => outcome.duplicate, isTerminal: () => outcome.terminal };
}

/** A checkpoint or a stream replay can already hold a call's result; keep one per call. */
function appendLiveEvent({ events, event }: { events: AgentEvent[]; event: AgentEvent }): AgentEvent[] {
  return event.kind === 'tool_result' ? mergeRunEvents({ saved: events, incoming: [event] }, {}) : [...events, event];
}

function releaseTerminalRun({ refs }: { refs: RunStreamRefs }, _options = {}): void {
  refs.awaitCancellation = null;
  refs.finishCancellation?.();
  refs.finishCancellation = null;
}

function settleTerminalRun({ session, event }: { session: RunStreamSession; event: TurnTerminalEvent }, _options = {}): void {
  const { refs, setState } = session;
  if (event.runId) {
    refs.runId = event.runId;
    refs.acceptance?.resolve({ runId: event.runId });
  }
  refs.terminalOutcome = { ...event, ...(refs.runId ? { runId: refs.runId } : {}) };
  releaseTerminalRun({ refs });
  const statuses = { succeeded: 'done', failed: 'error', canceled: 'canceled' } as const;
  setState(previous => ({ ...previous, runId: event.runId ?? previous.runId, status: statuses[event.status],
    ...(event.endedAt === undefined ? {} : { endedAt: event.endedAt }),
    error: event.error ?? (event.status === 'failed' ? previous.error : null),
    events: mergeRunEvents({ saved: previous.events, incoming: event.events }, {}), toolInputDeltas: {},
  }));
}

function settleDuplicateRun({ session }: { session: RunStreamSession }, { attemptId }: { attemptId?: string } = {}): void {
  const { refs, setState, onDuplicate } = session;
  refs.acceptance?.resolve(null);
  releaseTerminalRun({ refs });
  refs.runId = null;
  teardownSubscription({ refs });
  setState({ ...INITIAL_STATE, status: 'duplicate' });
  onDuplicate?.({ outcome: 'duplicate', ...(attemptId !== undefined ? { attemptId } : {}) });
}

function cancellationOptions({ timeoutMs }: { timeoutMs: number | undefined }, _options = {}): { timeoutMs?: number } {
  return timeoutMs === undefined ? {} : { timeoutMs };
}

function acceptRunCheckpoint({ session, message }: { session: RunStreamSession; message: ChatMessage }, _options = {}): void {
  const { refs, setState, transport, cancellationTimeoutMs } = session;
  const previousRunId = refs.runId;
  refs.runId = message.runId ?? previousRunId;
  if (message.runId) refs.acceptance?.resolve({ runId: message.runId });
  if (message.runId && message.runId !== previousRunId) {
    refs.awaitCancellation = createAwaitableRunCancellation({ transport, acceptance: Promise.resolve({ runId: message.runId }) },
      cancellationOptions({ timeoutMs: cancellationTimeoutMs }));
  }
  setState(previous => applyRunCheckpoint({ previous, message, localFailures: refs.localFailures }));
}

function finishRunStartFailure({ session, generation, stream, error }: {
  session: RunStreamSession; generation: number; stream: ReturnType<typeof makeHandlers>; error: unknown;
}, _optional = {}): { runId: string } | null {
  const { refs, setState } = session;
  refs.canceledGenerations.delete(generation);
  if (refs.generation !== generation || stream.isDuplicate()) return null;
  if (refs.runId !== null) return { runId: refs.runId };
  if (!stream.isTerminal()) setState(previous => ({ ...previous, status: 'error', error: normalizeOperationError({ error }) }));
  return null;
}

async function startRun({ session, input }: { session: RunStreamSession; input: StartRunOptions }, _options = {}): Promise<{ runId: string } | null> {
  const { refs, setState, transport, cancellationTimeoutMs, report } = session;
  teardownSubscription({ refs });
  refs.canceling = null;
  refs.finishCancellation = null;
  refs.terminalOutcome = null;
  const generation = ++refs.generation;
  refs.runId = null;
  const subscriptionAbort = new AbortController(), cancelAbort = new AbortController();
  refs.subscriptionAbort = subscriptionAbort;
  refs.cancelAbort = cancelAbort;
  setState({ ...INITIAL_STATE, status: 'streaming' });
  const acceptance = createRunAcceptance({});
  refs.acceptance = acceptance;
  refs.awaitCancellation = createAwaitableRunCancellation({ transport, acceptance: acceptance.promise },
    cancellationOptions({ timeoutMs: cancellationTimeoutMs }));
  const stream = makeHandlers({ session, generation }, input);
  try {
    // Acceptance/checkpoints/terminal receipts can arrive while transport disposal still waits.
    const accepted = await Promise.race([transport.startRun({ ...input, signal: subscriptionAbort.signal, cancelSignal: cancelAbort.signal }, stream.handlers), acceptance.promise]);
    if (accepted === null) return null;
    const { runId } = accepted;
    if (stream.isDuplicate()) return null;
    acceptance.resolve({ runId });
    if (refs.generation !== generation) {
      // Only cancellation owns an orphan; superseding a subscription must not stop its run.
      if (refs.canceledGenerations.delete(generation)) {
        runStopRunHostEffect({ effectName: 'transport.stopRun (orphaned generation)', transport, runId }, { report });
      }
      return { runId };
    }
    refs.runId = runId;
    stream.sink?.({ kind: 'accepted', runId });
    setState(previous => ({ ...previous, runId }));
    return { runId };
  } catch (error) {
    acceptance.resolve(null);
    stream.sink?.({ kind: 'state', status: 'disconnected' });
    return finishRunStartFailure({ session, generation, stream, error });
  }
}

async function reattachRun({ session, runId, initialEvents }: { session: RunStreamSession; runId: string; initialEvents: AgentEvent[] }, _options = {}): Promise<void> {
  const { refs, setState, transport, cancellationTimeoutMs } = session;
  teardownSubscription({ refs });
  refs.canceling = null;
  refs.finishCancellation = null;
  refs.terminalOutcome = null;
  const generation = ++refs.generation;
  refs.runId = runId;
  refs.acceptance = null;
  const subscriptionAbort = new AbortController();
  refs.subscriptionAbort = subscriptionAbort;
  refs.cancelAbort = new AbortController();
  setState({ ...INITIAL_STATE, runId, status: 'streaming', events: initialEvents });
  refs.awaitCancellation = createAwaitableRunCancellation({ transport, acceptance: Promise.resolve({ runId }) },
    cancellationOptions({ timeoutMs: cancellationTimeoutMs }));
  const stream = makeHandlers({ session, generation });
  stream.sink?.({ kind: 'accepted', runId });
  stream.sink?.({ kind: 'projection', events: initialEvents });
  try {
    // Pass the same signal that reset/unmount/replacement tears down to avoid orphan subscriptions.
    await transport.reattachRun(runId, stream.handlers, { signal: subscriptionAbort.signal });
  } catch (err) {
    stream.sink?.({ kind: 'state', status: 'disconnected' });
    if (refs.generation !== generation || stream.isDuplicate() || stream.isTerminal()) return;
    setState(previous => ({ ...previous, status: 'error', error: normalizeOperationError({ error: err }) }));
  }
}

function cancelRun({ session }: { session: RunStreamSession }, _options = {}): void {
  const { refs, setState, transport, report } = session;
  refs.cancelAbort?.abort();
  const runId = refs.runId;
  // Record before the bump so a late acceptance stops the run canceled while still pending.
  if (runId === null) refs.canceledGenerations.add(refs.generation);
  refs.generation += 1;
  teardownSubscription({ refs });
  setState(previous => ({ ...previous, status: 'canceled' }));
  if (runId) runStopRunHostEffect({ effectName: 'transport.stopRun (cancel)', transport, runId }, { report });
}

function cancelRunAndWait({ session }: { session: RunStreamSession }, _options = {}): Promise<void> {
  const { refs, setState } = session;
  if (refs.canceling !== null) return refs.canceling;
  const wait = refs.awaitCancellation;
  if (wait === null) return Promise.resolve();
  const generation = refs.generation;
  // Keep signals alive until acceptance/stop acknowledge; aborting first can lose the only run ID.
  const terminal = new Promise<void>(resolve => { refs.finishCancellation = resolve; });
  const pending = Promise.race([wait(), terminal]).then(() => {
    if (refs.generation !== generation) return;
    refs.generation += 1;
    teardownSubscription({ refs });
    setState(previous => ({ ...previous, status: previous.status === 'streaming' ? 'canceled' : previous.status }));
  }).finally(() => { if (refs.canceling === pending) { refs.canceling = null; refs.finishCancellation = null; } });
  refs.canceling = pending;
  return pending;
}

function resetRunStream({ session }: { session: RunStreamSession }, _options = {}): void {
  const { refs, setState } = session;
  refs.generation += 1;
  refs.runId = null;
  refs.acceptance = null;
  refs.awaitCancellation = null;
  refs.canceling = null;
  refs.finishCancellation = null;
  refs.terminalOutcome = null;
  teardownSubscription({ refs });
  setState(INITIAL_STATE);
}
