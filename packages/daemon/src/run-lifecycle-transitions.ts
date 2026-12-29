import { finishInsideEmit } from './run-emit-queue.js';
import { createRunTiming } from './run-timing.js';
import { reasonEvidence, terminalEvidence } from './run-failure.js';
import { isTerminalRunState } from '@jini-ai/protocol';
import type { RunCancelRequest, RunEndPayload, RunStatus } from '@jini-ai/protocol';
import type { TerminalRunOutcome } from './close-status.js';
import type { EventLog } from './event-log.js';
import type { FinishRunInput, ResumeRunResult, RunLifecycle, Unsubscribe } from './run-lifecycle.js';
import { flushHeldStderr, notifySubscribers, toRunEvent } from './run-lifecycle-events.js';
import type { RunRecord, createRunLookup } from './run-lifecycle-registry.js';
import { toPublicStatus } from './run-lifecycle-registry.js';
import type { createSlowRunNoticeHandler, createTerminalRunTracker, createTerminalRunUntracker } from './run-lifecycle-timers.js';
import { armSlowRunWatchdogIfConfigured } from './run-lifecycle-timers.js';

/** Vocabulary-firewall bridge: `RunState` uses `'cancelled'` (extraction-plan §12 C5's own cited canary), `RunEndPayload.status` uses `'canceled'`. Both live in `@jini-ai/protocol`, which is out of scope for this task — bridged here rather than fixed upstream. */
const TERMINAL_OUTCOME_TO_END_STATUS: Record<TerminalRunOutcome, NonNullable<RunEndPayload['status']>> = {
  succeeded: 'succeeded',
  failed: 'failed',
  cancelled: 'canceled',
};

/** Settles like `promise`, or rejects with the signal's reason once it aborts; the listener is always released. */
function abortable({ promise }: { promise: Promise<unknown> | undefined }, { signal }: { signal: AbortSignal | undefined }): Promise<unknown> {
  if (!signal) return Promise.resolve(promise);
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = (): void => { reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => { signal.removeEventListener('abort', onAbort); });
  });
}

/** Registers a terminal waiter; an abort removes it again so a cancelled wait retains nothing. */
function parkTerminalWaiter({ record }: { record: RunRecord }, { signal }: { signal: AbortSignal | undefined }): Promise<RunStatus> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      const index = record.terminalWaiters.indexOf(waiter);
      if (index >= 0) record.terminalWaiters.splice(index, 1);
      reject(signal?.reason);
    };
    const waiter = (status: RunStatus): void => {
      signal?.removeEventListener('abort', onAbort);
      resolve(status);
    };
    record.terminalWaiters.push(waiter);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function resolveTerminalWaiters(record: RunRecord): void {
  const waiters = record.terminalWaiters.splice(0, record.terminalWaiters.length);
  const status = toPublicStatus(record);
  for (const resolve of waiters) {
    resolve(status);
  }
}

function notifyCancellation(record: RunRecord, request: RunCancelRequest): void {
  // Every driver needs its stop signal. Preserve the first failure for the caller after fan-out.
  const failures: unknown[] = [];
  for (const listener of [...record.cancelListeners]) {
    try { listener(request); }
    catch (error) { failures.push(error); }
  }
  if (failures.length) throw failures[0];
}

export function createRunCancelMethod({ requireRun, recordStop }: { requireRun: ReturnType<typeof createRunLookup>; recordStop?: ((record: RunRecord, runId: string) => void) | undefined }): RunLifecycle["cancel"] {
  return async function cancel(request: RunCancelRequest): Promise<RunStatus> {
    const record = requireRun(request.runId);
    await record.startPromise;
    if (record.finishPromise) {
      return record.finishPromise;
    }
    if (isTerminalRunState({ state: record.status.state })) {
      return toPublicStatus(record);
    }
    if (record.lastCancelRequest === undefined) recordStop?.(record, request.runId);
    record.lastCancelRequest = request;
    record.status.updatedAt = Date.now();
    notifyCancellation(record, request);
    return toPublicStatus(record);
  };
}

export function createRunOnCancelRequestedMethod({ requireRun }: { requireRun: ReturnType<typeof createRunLookup> }): RunLifecycle["onCancelRequested"] {
  /**
   * Registers a cancel-intent listener. If `cancel()` was already called
   * for this run before this subscription, the listener fires immediately
   * with the original request (mirrors `AbortSignal`'s `aborted`+`addEventListener`
   * pairing) — otherwise a driver that attaches after the cancel already
   * happened would silently never learn about it, since a plain
   * subscribe-for-future-events registry has no memory of past firings.
   */
  return function onCancelRequested({ runId, listener }: { readonly runId: string; readonly listener: (request: RunCancelRequest) => void }): Unsubscribe {
    const record = requireRun(runId);
    if (record.lastCancelRequest) {
      listener(record.lastCancelRequest);
    }
    record.cancelListeners.add(listener);
    return () => record.cancelListeners.delete(listener);
  };
}

/**
 * Appends 'end' and commits the terminal transition. With a prepared-emit queue (the media offload),
 * it first waits, bounded, for the emits already queued, so a tool result still saving its screenshot
 * is logged before 'end' instead of being refused after it; then the seal refuses the rest.
 */
async function commitFinish({ record, finishInput, eventLog, trackTerminalRun, sealEmits }: {
  readonly record: RunRecord; readonly finishInput: FinishRunInput; readonly eventLog: EventLog;
  readonly trackTerminalRun: ReturnType<typeof createTerminalRunTracker>; readonly sealEmits: ((record: RunRecord) => Promise<() => void>) | undefined;
}): Promise<RunStatus> {
  // No queue, no extra tick: 'end' is appended exactly as it was before the offload existed.
  const unseal = sealEmits === undefined ? undefined : await sealEmits(record);
  try {
    // A bounded queue drain can leave the stop request behind a slow emit.
    if (record.pendingStop) await record.pendingStop();
    // Only when something is held, so a run without held stderr gets no extra tick.
    if (record.heldStderr !== undefined) await flushHeldStderr({ runId: finishInput.runId, record, eventLog });
    const timing = record.timing?.finish(Date.now());
    const endPayload: RunEndPayload = {
      ...(timing === undefined ? {} : { timing }),
      ...terminalEvidence(record, finishInput),
      code: finishInput.code,
      signal: finishInput.signal,
      status: TERMINAL_OUTCOME_TO_END_STATUS[finishInput.status],
      resumable: finishInput.resumable,
      ...reasonEvidence(record, finishInput.reason),
      ...(finishInput.sessionRef !== undefined ? { sessionRef: finishInput.sessionRef } : {}),
    };
    const endEntry = await eventLog.append({ runId: finishInput.runId, event: 'end', data: endPayload });

    // Commit the in-memory terminal transition only after its durable end entry exists. Until
    // then `finishPromise` reserves the transition and blocks emits/concurrent finishes.
    record.watchdog?.cancel({});
    record.slowRunWatchdog?.cancel({});
    record.status.state = finishInput.status;
    record.status.updatedAt = endEntry.recordedAt;
    record.status.endedAt = endEntry.recordedAt;
    record.resumable = finishInput.resumable;
    record.terminalEndEntry = endEntry;
    delete record.lastFailure;
    delete record.timing;
    delete record.watchdogExpiry;
    delete record.stderrTail;
    trackTerminalRun(finishInput.runId, record, endEntry.recordedAt);
    const endEvent = toRunEvent({ runId: finishInput.runId, entry: endEntry });
    notifySubscribers(record, endEvent);

    resolveTerminalWaiters(record);
    return toPublicStatus(record);
  } finally {
    // Once 'end' is logged the terminal state refuses emits; if it failed to log, the run is still live.
    unseal?.();
  }
}

function watchdogFinish({ record, finishInput }: { record: RunRecord; finishInput: FinishRunInput }): FinishRunInput {
  const expiry = record.watchdogExpiry;
  if (expiry === undefined || finishInput.status === 'succeeded') return finishInput;
  if (expiry.completed) return { ...finishInput, status: 'succeeded', code: null, signal: null, resumable: false };
  return {
    ...finishInput, status: 'failed', resumable: false,
    failure: {
      code: 'RUN_INACTIVITY_TIMEOUT', nativeEventType: 'inactivity-watchdog', nativeEventText: 'Stopped by inactivity watchdog',
      ...(finishInput.sessionRef === undefined ? {} : { nativeThreadId: finishInput.sessionRef }),
    },
  };
}

export function createRunFinishMethod({ requireRun, eventLog, trackTerminalRun, sealEmits }: { requireRun: ReturnType<typeof createRunLookup>; eventLog: EventLog; trackTerminalRun: ReturnType<typeof createTerminalRunTracker>; sealEmits?: (record: RunRecord) => Promise<() => void> }): RunLifecycle["finish"] {
  return async function finish(requiredArgs: Pick<FinishRunInput, "runId" | "status" | "code" | "signal" | "resumable">, optionalArgs: Pick<FinishRunInput, "sessionRef" | "reason" | "failure"> = {}): Promise<RunStatus> {
    const finishInput: FinishRunInput = { ...requiredArgs, ...optionalArgs };
    const record = requireRun(finishInput.runId);
    if (finishInsideEmit(record, () => finish(requiredArgs, optionalArgs))) return toPublicStatus(record);
    await record.startPromise;
    if (record.finishPromise) {
      return record.finishPromise;
    }
    if (isTerminalRunState({ state: record.status.state })) {
      return toPublicStatus(record);
    }
    const finishing = commitFinish({ record, finishInput: watchdogFinish({ record, finishInput }), eventLog, trackTerminalRun, sealEmits });
    record.finishPromise = finishing;
    try {
      return await finishing;
    } finally {
      if (record.finishPromise === finishing) {
        record.finishPromise = undefined;
      }
    }
  };
}

export function createRunResumeMethod({ requireRun, untrackTerminalRun, slowRunThresholdMs, handleSlowRunNotice, recordRunTiming }: { requireRun: ReturnType<typeof createRunLookup>; untrackTerminalRun: ReturnType<typeof createTerminalRunUntracker>; slowRunThresholdMs: number | undefined; handleSlowRunNotice: ReturnType<typeof createSlowRunNoticeHandler>; recordRunTiming: boolean | undefined }): RunLifecycle["resume"] {
  return async function resume({ runId }: { readonly runId: string }): Promise<ResumeRunResult> {
    const record = requireRun(runId);
    // An end subscriber can request a retry while finish is still notifying waiters.
    // Let that attempt publish its outcome and release the emit queue before resuming.
    if (record.resumable && record.finishPromise) await record.finishPromise;
    const eligible = isTerminalRunState({ state: record.status.state }) && record.resumable;
    if (!eligible) {
      return { run: toPublicStatus(record), resumed: false };
    }
    untrackTerminalRun(runId, record);
    const now = Date.now();
    if (recordRunTiming) record.timing = createRunTiming(now);
    record.status.state = 'running';
    record.status.updatedAt = now;
    record.status.endedAt = undefined;
    record.resumable = false;
    record.lastCancelRequest = undefined;
    record.terminalEndEntry = undefined;
    delete record.failureTrace;
    // Mirrors `start()`'s own arm call: a resumed run gets exactly the same fresh slow-run window a
    // freshly-started one does. Without this, `finish()`'s `record.slowRunWatchdog?.cancel()` (which
    // never fires again on its own — the underlying timer is one-shot) left the notice permanently
    // dark for the rest of a resumed run's life, silently disabling a feature the run is otherwise
    // still eligible for. Suspensions left open when the run ended can never be resumed (resume is a
    // no-op on a terminal run), so they are dropped here or they would keep the notice dark forever.
    record.slowRunSuspensions = 0;
    record.rearmWatchdog?.();
    armSlowRunWatchdogIfConfigured({ record: record, timeoutMs: slowRunThresholdMs, onTimeout: () => {
      void handleSlowRunNotice(runId);
    } });
    // No protocol event is emitted here: none of RunProtocolEvent's six
    // kinds represents "resumed" (extraction-plan scope decision — see
    // archived provenance ledger). The event log's cursor sequence continues
    // unbroken; only RunStatus.state changes.
    return { run: toPublicStatus(record), resumed: true };
  };
}

export function createRunWaitForTerminalMethod({ requireRun }: { requireRun: ReturnType<typeof createRunLookup> }): RunLifecycle["waitForTerminal"] {
  return async function waitForTerminal({ runId }: { readonly runId: string }, { signal }: { readonly signal?: AbortSignal } = {}): Promise<RunStatus> {
    const record = requireRun(runId);
    // Awaited (and *propagated*, unlike in `get`/`list`) before any waiter is registered. A run
    // whose durable start append rejects is unwound, and nothing ever calls `finish()` for it — so
    // a waiter parked inside that window would never be resolved by anyone. Failing the wait with
    // the same error that failed the start is the only honest terminal answer, and awaiting first
    // means `terminalWaiters` can only ever hold waiters for a run that really does exist.
    // The abort signal is observed during that wait too: a stalled start append must not strand
    // a caller that has already given up (a pre-aborted signal rejects at once).
    await abortable({ promise: record.startPromise }, { signal });
    if (isTerminalRunState({ state: record.status.state })) {
      return toPublicStatus(record);
    }
    return parkTerminalWaiter({ record }, { signal });
  };
}
