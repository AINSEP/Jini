/**
 * @module ai-trace-lifecycle
 *
 * Wraps a {@link RunLifecycle} so every run it drives is also recorded as an AI trace. This is
 * the single tap for every provider path: child stream parsers (Claude Code, Qoder,
 * Codex/OpenCode/Cursor/Kimi JSON streams), ACP sessions and pi-rpc all publish their normalized
 * events through `lifecycle.emit({ event: 'agent' })`. Observing the committed stream also sees
 * watchdog-driven terminal transitions, which call the base lifecycle's closed-over `finish()`.
 * Hosts that pass no sink never call this, so tracing off costs nothing.
 *
 * What it cannot see: the user prompt (the kernel only holds an opaque `contextRef`) — hosts that
 * want to supply a different input can call `noteRunInput` before the CLI launch. A resumed run keeps
 * its first trace closed and records the new attempt as a trace of its own, linked to the first.
 */
import { randomBytes } from 'node:crypto';
import { constants } from 'node:os';
import {
  createAiTraceRecorder,
  type AiRunOutcome,
  type AiTraceRecorder,
  type AiTraceRecorderOptions,
  type AiTraceSink,
} from '@jini-ai/core/contracts/ai-trace';
import type { FinishedOperation, ObservabilityPort, TraceIds } from '@jini-ai/core/contracts/observability';
import type { RunProtocolEvent, RunStatus } from '@jini-ai/protocol';
import { deriveRunErrorCode } from './run/core/result.js';
import type { RunLifecycle } from './run-lifecycle.js';
import { DEFAULT_MAX_TERMINAL_RUNS } from './run-lifecycle-registry.js';

export interface AiTracingOptions extends Pick<AiTraceRecorderOptions, 'capture' | 'exactSecrets' | 'maxCapturedChars' | 'onSinkError' | 'now'> {
  /** Maps an agent id (`claude`, `codex`, `gemini`, …) to the provider label a backend groups by. Default: the agent id. */
  readonly providerOf?: (args: { agentId: string }) => string | null;
  /** Host session/chat id for a run's opaque `contextRef`. Default: the contextRef itself; a
   * JSON object ref instead gives its `conversationId`, else nothing (such a ref can carry the user's message). */
  readonly sessionOf?: (args: { contextRef: string }) => string | null;
  /** Reads the active request trace when a run starts.
   * Also records committed run lifecycle spans when that port is available. */
  readonly observability?: Pick<ObservabilityPort, 'activeTraceIds' | 'recordFinished'> | undefined;
}

export interface TracedRunLifecycle extends RunLifecycle {
  /** Records the prompt text for a run's trace (subject to the capture mode). No-op for unknown runs. */
  noteRunInput(args: { runId: string; input: string }, options?: { fallback?: true }): void;
  /** Host teardown: releases every open trace WITHOUT finishing it (no terminal outcome is invented)
   * and cancels background terminal waits, so a retained lifecycle keeps no recorder or waiter. Never throws. */
  dispose(): void;
}

/** A structured launch ref is JSON that includes the prompt, so only its conversation id may be recorded. */
function defaultSessionOf({ contextRef }: { contextRef: string }): string | null {
  if (!contextRef.startsWith('{')) return contextRef;
  try {
    const { conversationId } = JSON.parse(contextRef) as { conversationId?: unknown };
    return typeof conversationId === 'string' ? conversationId : null;
  } catch {
    return null;
  }
}

interface TerminalTrace { failure?: import('@jini-ai/core/redaction').FailureRecord | undefined; runId: string; outcome: AiRunOutcome; fallbackErrorCode?: string | null }
/** What a resumed attempt reuses. `parentTrace` is the host request that started the run. */
interface TraceOrigin { agentId: string; sessionId: string | null; parentTrace?: TraceIds | undefined }
interface TraceEntry extends TraceOrigin { recorder: AiTraceRecorder; traceId: string; unsubscribe?: () => void; inputRecorded?: true }
/** A closed trace whose run may resume; `endCursor` is where its recorded history stops. */
interface EndedTrace extends TraceOrigin { endCursor?: string | undefined }

/** Only tracing effects are contained; the underlying lifecycle's errors still propagate. */
function containTraceFailure({ action, onSinkError }: { action: () => void; onSinkError: AiTracingOptions['onSinkError'] }): void {
  try { action(); } catch (error) {
    try { onSinkError?.(error); } catch { /* Reporting must not change committed run behavior. */ }
  }
}

/** Finishes and releases one run's trace entry; a no-op for an unknown run. */
function closeTrace(
  { recorders, runId, outcome, failure, fallbackErrorCode = null, safely }: TerminalTrace & { recorders: Map<string, TraceEntry>; safely: (args: { action: () => void }) => void },
): void {
  const entry = recorders.get(runId);
  if (!entry) return;
  try {
    safely({ action: () => entry.recorder.finish({ outcome }, { failure, fallbackErrorCode }) });
  } finally {
    recorders.delete(runId);
    safely({ action: () => entry.unsubscribe?.() });
  }
}

/** Releases every open trace WITHOUT finishing it: no terminal outcome is invented. */
function releaseAllTraces({ recorders, safely }: { recorders: Map<string, TraceEntry>; safely: (args: { action: () => void }) => void }): void {
  for (const [runId, entry] of recorders) {
    recorders.delete(runId);
    safely({ action: () => entry.unsubscribe?.() });
  }
}

/** The trace outcome a terminal `end` event maps to. */
function endOutcome({ event }: { event: Extract<RunProtocolEvent, { kind: 'end' }> }): AiRunOutcome {
  const { status } = event.payload;
  return status === 'canceled' ? 'cancelled' : status ?? 'failed';
}

/** Only an observed process result can fill a missing code. Always exclude stderr.
 * Accept only the runtime's fixed signal names. */
function terminalCode({ event }: { event: Extract<RunProtocolEvent, { kind: 'end' }> }): string | null {
  const { code, signal, status } = event.payload;
  if (status !== 'failed') return null;
  const knownSignal = exitSignal(signal);
  const exitCode = Number.isSafeInteger(code) && code !== 0 ? code : null;
  if (!knownSignal && exitCode === null) return null;
  return deriveRunErrorCode({ status: { status, signal: knownSignal, exitCode } }) ?? null;
}

function exitSignal(signal: string | null | undefined): string | null {
  return typeof signal === 'string' && Object.hasOwn(constants.signals, signal) ? signal : null;
}

type LifecycleSpan = Omit<FinishedOperation, 'traceId' | 'traceparent'>;

function processExitSpan(event: Extract<RunProtocolEvent, { kind: 'end' }>): LifecycleSpan | undefined {
  const { code } = event.payload;
  const signal = exitSignal(event.payload.signal);
  // Restart and supervisor failures can close a run without observing a child exit.
  if (!Number.isSafeInteger(code) && signal === null) return undefined;
  const outcome = endOutcome({ event });
  return {
    kind: 'run',
    name: 'process.exit',
    startedAt: event.ts,
    durationMs: 0,
    outcome,
    failed: outcome === 'failed',
    attributes: {
      ...(code !== null && Number.isSafeInteger(code) ? { 'process.exit_code': code } : {}),
      ...(signal === null ? {} : { 'process.exit_signal': signal }),
      ...(event.payload.workSaved ? { 'run.work_saved': 1 } : {}),
    },
  };
}

/** Links a policy or receipt to the tool invocation without retaining its inputs or card text. */
function approvalSpan(event: Extract<RunProtocolEvent, { kind: 'approval-evidence' }>): LifecycleSpan {
  const { id, evidence } = event.payload;
  return {
    kind: 'approval', name: `approval.${evidence.phase}`,
    startedAt: event.ts, durationMs: 0, outcome: evidence.outcome, failed: false,
    attributes: {
      'approval.id': id,
      'tool.id': evidence.toolId,
      'tool.execution_id': evidence.executionId,
      ...(evidence.toolUseId === undefined ? {} : { 'tool.use_id': evidence.toolUseId }),
      ...('respondedBy' in evidence && evidence.respondedBy !== undefined ? { 'approval.responded_by': evidence.respondedBy } : {}),
    },
  };
}

function lifecycleSpan(event: RunProtocolEvent): LifecycleSpan | undefined {
  if (event.kind === 'end') return processExitSpan(event);
  if (event.kind === 'approval-evidence') return approvalSpan(event);
  // The committed Stop event proves receipt, while the end event records the actual outcome.
  if (event.kind === 'stop-requested') return {
    kind: 'run', name: 'run.stop-requested', startedAt: event.ts,
    durationMs: 0, outcome: 'accepted', failed: false,
  };
  return undefined;
}

/** A span keeps the run's own trace id and names the host request as its parent. */
function inRunTrace({ span, entry }: { span: LifecycleSpan; entry: Pick<TraceEntry, 'traceId' | 'parentTrace'> }): FinishedOperation {
  const { traceId, parentTrace } = entry;
  return { ...span, traceId, ...(parentTrace && { traceparent: `00-${parentTrace.traceId}-${parentTrace.spanId}-01` }) };
}

/** Feeds one non-terminal committed event to its run's recorder (agent and error events only). */
function recordTraceEvent({ event, recorder }: { event: RunProtocolEvent; recorder: AiTraceRecorder | undefined }): void {
  if (event.kind === 'agent') recorder?.observe(event.payload as unknown as Record<string, unknown>);
  if (event.kind === 'error') recorder?.observe({ type: 'error', message: event.payload.message, messageIsOutput: event.payload.messageIsOutput, code: event.payload.error?.code, requestId: event.payload.error?.requestId, failure: event.payload.failure });
}

/** Use only terminal facts from the recovered ledger; the old process already wrote its trace. */
function finishInterruptedTrace({ run, sink, options }: { run: RunStatus; sink: AiTraceSink; options: AiTracingOptions }): void {
  const { endedAt, failure } = run;
  if (run.state !== 'failed' || failure?.code !== 'RUN_INTERRUPTED' || endedAt === undefined) return;
  const recorder = createAiTraceRecorder({ runId: run.id, agentId: 'unknown', sink: {
    capture: 'off',
    keepsErrorText: sink.keepsErrorText === true,
    record: (event) => {
      // The original start row belongs to the previous process and must never be replaced.
      if (event.kind === 'run_finished') sink.finishInterrupted?.(event);
    },
  } }, { ...options, capture: 'off', now: () => endedAt });
  recorder.finish({ outcome: 'failed' }, { failure });
}

/**
 * Records the lifecycle's committed stream, including internal terminal transitions.
 * @param required - Existing lifecycle owner and vendor-neutral sink.
 * @param options - Capture policy, mappings, clock, pricing, and guarded error reporting.
 * @returns The lifecycle with traced starts and prompt capture; run results and errors are preserved.
 * @complexity O(1) per live event; initial replay uses the lifecycle's O(e) stream for e committed events.
 */
export function withAiTracing({ lifecycle, sink }: { lifecycle: RunLifecycle; sink: AiTraceSink }, options: AiTracingOptions = {}): TracedRunLifecycle {
  const recorders = new Map<string, TraceEntry>();
  const ended = new Map<string, EndedTrace>();
  const { providerOf = ({ agentId }) => agentId, sessionOf = defaultSessionOf, observability, ...recorderOptions } = options;
  const teardown = new AbortController();

  const safely = ({ action }: { action: () => void }): void => containTraceFailure({ action, onSinkError: options.onSinkError });

  function close(terminal: TerminalTrace): void {
    closeTrace({ recorders, ...terminal, safely });
  }

  function observe({ event, entry }: { event: RunProtocolEvent; entry: TraceEntry }): void {
    // A late replay after terminal closure, or from before a resume, must not write a second exit point.
    if (recorders.get(event.runId) !== entry) return;
    if (observability?.recordFinished) safely({ action: () => {
      const span = lifecycleSpan(event);
      if (span) observability.recordFinished?.(inRunTrace({ span, entry }));
    } });
    if (event.kind === 'end' && event.payload.resumable) keepForResume({ runId: event.runId, entry, endCursor: event.opaqueCursor });
    if (event.kind === 'end') return close({ runId: event.runId, outcome: endOutcome({ event }), failure: event.payload.failure, fallbackErrorCode: terminalCode({ event }) });
    recordTraceEvent({ event, recorder: entry.recorder });
  }

  /** Holds as many runs as the lifecycle itself keeps resumable, oldest out first. */
  function keepForResume({ runId, entry, endCursor }: { runId: string; entry: TraceOrigin; endCursor?: string | undefined }): void {
    const { agentId, sessionId, parentTrace } = entry;
    ended.delete(runId);
    ended.set(runId, { agentId, sessionId, parentTrace, endCursor });
    for (const oldest of ended.keys()) {
      if (ended.size <= DEFAULT_MAX_TERMINAL_RUNS) return;
      ended.delete(oldest);
    }
  }

  function activeTrace(): TraceIds | undefined {
    let trace: TraceIds | undefined;
    safely({ action: () => {
      const active = observability?.activeTraceIds?.({});
      if (active) trace = { traceId: active.traceId, spanId: active.spanId };
    } });
    return trace;
  }

  async function open({ runId, traceId, origin, linkedTo = origin.parentTrace }: {
    runId: string; traceId: string; origin: TraceOrigin; linkedTo?: TraceIds | undefined;
  }, { afterCursor, notBefore = 0 }: { afterCursor?: string | undefined; notBefore?: number | undefined } = {}): Promise<void> {
    const { agentId, sessionId } = origin;
    const recorder = createAiTraceRecorder({ sink, runId, agentId }, {
      ...recorderOptions, provider: providerOf({ agentId }), sessionId, traceId, ...(linkedTo && { parentTrace: linkedTo }),
    });
    const entry: TraceEntry = { ...origin, recorder, traceId };
    recorders.set(runId, entry);
    recorder.start({});
    const subscription = await lifecycle.stream({ runId, onEvent: (event) => {
      if (event.ts < notBefore) return;
      safely({ action: () => observe({ event, entry }) });
    } }, afterCursor === undefined ? {} : { afterCursor });
    if (subscription.kind !== 'ok') throw new Error(`AI trace subscription refused: ${subscription.kind}`);
    // A terminal event can arrive during replay, before stream returns its unsubscribe handle.
    if (!recorders.has(runId)) subscription.unsubscribe();
    else entry.unsubscribe = subscription.unsubscribe;
  }

  /** Not awaited: a slow or hung event-log replay must not delay the committed start or resume. The
   * recorder is registered synchronously; replay delivers anything emitted before subscribing. */
  function openInBackground(runId: string, opening: () => Promise<void>): void {
    void opening().catch((error: unknown) => {
      safely({ action: () => { throw error; } });
      finishWhenTerminal({ runId });
    });
  }

  /** Links a resumed attempt to the run's first trace when no host request connects the two. */
  function resumedFrom({ runId, at }: { runId: string; at: number }): TraceIds {
    const spanContext = { traceId: runId, spanId: randomBytes(8).toString('hex') };
    safely({ action: () => observability?.recordFinished?.({
      kind: 'run', name: 'run.resumed', traceId: runId, spanContext, startedAt: at, durationMs: 0, outcome: 'accepted', failed: false,
    }) });
    return spanContext;
  }

  async function openResumed({ runId, at }: { runId: string; at: number }): Promise<void> {
    // A run that another process ended left nothing here.
    const { endCursor, ...origin }: EndedTrace = ended.get(runId) ?? { agentId: 'unknown', sessionId: null };
    ended.delete(runId);
    // Without a cursor, the earlier attempt's events are told apart by time.
    await open({ runId, traceId: `${runId}:resumed:${at}`, origin, linkedTo: origin.parentTrace ?? resumedFrom({ runId, at }) },
      endCursor === undefined ? { notBefore: at } : { afterCursor: endCursor });
  }

  /** A failed subscription has already recorded run_started: finish the trace from the run's real
   * terminal state instead of dropping it. Background only, so tracing never affects the run; when
   * the outcome cannot be read (or `dispose` cancels the wait) it is not invented and the recorder
   * is just released. */
  function finishWhenTerminal({ runId }: { runId: string }): void {
    const entry = recorders.get(runId);
    // waitForTerminal resolves only terminal states, whose labels are exactly AiRunOutcome's.
    void Promise.resolve().then(() => lifecycle.waitForTerminal({ runId }, { signal: teardown.signal }))
      .then((status) => {
        if (!entry || recorders.get(runId) !== entry) return;
        keepForResume({ runId, entry });
        close({ runId, outcome: status.state as AiRunOutcome, failure: status.failure });
      })
      .catch(() => { if (recorders.get(runId) === entry) recorders.delete(runId); });
  }

  let recoveredTraces: Promise<void> | undefined;

  return {
    ...lifecycle,
    async rehydrate(required, optional) {
      await lifecycle.rehydrate(required, optional);
      if (!sink.finishInterrupted) return;
      recoveredTraces ??= lifecycle.list({}).then(runs => {
        for (const run of runs) safely({ action: () => finishInterruptedTrace({ run, sink, options: recorderOptions }) });
      }).catch(error => safely({ action: () => { throw error; } }));
      await recoveredTraces;
    },
    async start(required, optional = {}) {
      const result = await lifecycle.start(required, optional);
      // dispose() may run while the underlying start is pending; opening afterwards would leave a
      // recorder and subscription behind that no teardown will ever release.
      if (result.started && !teardown.signal.aborted) {
        const { id: runId } = result.run;
        const { agentId = 'unknown' } = optional;
        openInBackground(runId, async () => open({ runId, traceId: runId,
          origin: { agentId, sessionId: sessionOf({ contextRef: required.contextRef }), parentTrace: activeTrace() } }));
      }
      return result;
    },
    async resume(required) {
      const result = await lifecycle.resume(required);
      if (result.resumed && !teardown.signal.aborted) {
        const at = result.run.updatedAt ?? Date.now();
        openInBackground(result.run.id, () => openResumed({ runId: result.run.id, at }));
      }
      return result;
    },
    // start() has already opened the trace by the time a host knows the run id, so the prompt
    // rides the first model turn (where backends show a generation's input) rather than run_started.
    noteRunInput({ runId, input }, { fallback } = {}) {
      const entry = recorders.get(runId);
      // An explicit input supplied by the host takes precedence over the launch fallback.
      if (!entry || (fallback && entry.inputRecorded)) return;
      safely({ action: () => {
        entry.recorder.noteInput({ input });
        entry.inputRecorded = true;
      } });
    },
    dispose() {
      teardown.abort();
      releaseAllTraces({ recorders, safely });
      ended.clear();
    },
  };
}
