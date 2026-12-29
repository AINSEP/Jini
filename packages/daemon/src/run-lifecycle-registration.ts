import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { formatIncidentCopy, isIncidentId, UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { createRunTiming } from './run-timing.js';
import { isNonArrayRecord } from '@jini-ai/core/records';
import { randomUUID } from 'node:crypto';
import type { RunStartPayload } from '@jini-ai/protocol';
import type { TerminalRunOutcome } from './close-status.js';
import type { EventLog, EventLogEntry } from './event-log.js';
import type { CreateRunLifecycleInput, RunLifecycle, StartRunInput, StartRunResult } from './run-lifecycle.js';
import { toolRecordedDurableChange, type createRunEventWriter } from './run-lifecycle-events.js';
import type { RunRecord, createRunLookup } from './run-lifecycle-registry.js';
import {
  clearIdempotencyIndexEntryIfMatching,
  registerIdempotencyKeyIfPresent,
  resolveIdempotentReplayRunId,
  toPublicStatus,
} from './run-lifecycle-registry.js';
import type { createInactivityTimeoutHandler, createSlowRunNoticeHandler, createTerminalRunTracker } from './run-lifecycle-timers.js';
import { armSlowRunWatchdogIfConfigured, armWatchdogIfConfigured } from './run-lifecycle-timers.js';

/**
 * Reads the two run-level fields the kernel persists on a run's `'start'` entry. Both are absent
 * on a log whose start entry carried a non-record payload (or no start entry at all).
 */
function readStartMetadata(startEntry: EventLogEntry | undefined): {
  contextRef: string | undefined;
  idempotencyKey: string | undefined;
} {
  const candidate = { value: startEntry?.data };
  const startData = isNonArrayRecord(candidate) ? candidate.value : null;
  return {
    contextRef: typeof startData?.contextRef === 'string' ? startData.contextRef : undefined,
    idempotencyKey: typeof startData?.idempotencyKey === 'string' ? startData.idempotencyKey : undefined,
  };
}

/** Rebuilds the public status block for a rehydrated run from its first/last/start/end log entries. */
function rehydratedStatus(
  runId: string,
  bounds: {
    startEntry: EventLogEntry | undefined;
    endEntry: EventLogEntry | undefined;
    firstEntry: EventLogEntry;
    lastEntry: EventLogEntry;
    terminal: { state: TerminalRunOutcome; resumable: boolean } | null;
  },
): RunRecord['status'] {
  return {
    id: runId,
    state: bounds.terminal?.state ?? 'running',
    startedAt: bounds.startEntry?.recordedAt ?? bounds.firstEntry.recordedAt,
    updatedAt: bounds.lastEntry.recordedAt,
    endedAt: bounds.endEntry?.recordedAt,
  };
}

/**
 * Rebuilds one in-memory `RunRecord` from a run's replayed durable entries. Volatile fields
 * (listeners, subscribers, watchdog, in-flight promises) cannot survive a restart and are reset.
 */
function rehydratedRunRecord(
  runId: string,
  entries: readonly EventLogEntry[],
): { record: RunRecord; idempotencyKey: string | undefined; terminalAt: number | undefined } {
  const startEntry = entries.find((entry) => entry.event === 'start');
  const firstEntry = entries[0]!;
  const lastEntry = entries[entries.length - 1]!;
  // A resumed attempt can have an earlier end followed by new output.
  const endEntry = lastEntry.event === 'end' ? lastEntry : undefined;
  const terminal = endEntry === undefined ? null : terminalStateFromEndEntry(endEntry);
  const { contextRef, idempotencyKey } = readStartMetadata(startEntry);
  return {
    record: {
      ...buildNewRunRecord({ startInput: { contextRef, idempotencyKey }, runId, now: firstEntry.recordedAt }),
      status: rehydratedStatus(runId, { startEntry, endEntry, firstEntry, lastEntry, terminal }),
      resumable: terminal?.resumable ?? false,
      terminalEndEntry: endEntry,
      // Recover a confirmed commit even if the daemon died before writing the terminal outcome.
      ...(entries.some(entry => entry.event === 'agent' && toolRecordedDurableChange(entry.data))
        ? { workSaved: true as const } : {}),
    },
    idempotencyKey,
    // Terminal exactly when the log holds an 'end' entry (`terminal` is derived from it), so the
    // end entry's own timestamp is the terminal time — never a "now" substitute.
    terminalAt: endEntry?.recordedAt,
  };
}

function terminalStateFromEndEntry(entry: EventLogEntry): { state: TerminalRunOutcome; resumable: boolean } {
  const candidate = { value: entry.data };
  if (!isNonArrayRecord(candidate)) return { state: 'failed', resumable: false };
  const status = candidate.value.status;
  const unsuccessful: TerminalRunOutcome = status === 'canceled' ? 'cancelled' : 'failed';
  const state: TerminalRunOutcome = status === 'succeeded' ? 'succeeded' : unsuccessful;
  return { state, resumable: candidate.value.resumable === true };
}

/** The durable `'start'` entry's payload — pure field mapping, split out of `start()` so its two optional-field spreads don't count toward that method's own complexity. */
export function buildStartPayload({ runId, startInput }: { readonly runId: string; readonly startInput: Pick<StartRunInput, 'contextRef' | 'agentId' | 'idempotencyKey'> }
): RunStartPayload {
  return {
    runId,
    contextRef: startInput.contextRef,
    ...(startInput.agentId !== undefined ? { agentId: startInput.agentId } : {}),
    ...(startInput.idempotencyKey !== undefined ? { idempotencyKey: startInput.idempotencyKey } : {}),
  };
}

/**
 * Constructs a fresh in-memory `RunRecord` for a new `start()` call. Pure field mapping with no
 * branches at all — not exported (would leak the private `RunRecord` type), kept as a named
 * function purely so `start()` itself reads as "build the record, register it" rather than an
 * 11-field literal inline.
 */
function buildNewRunRecord({ startInput, runId, now }: {
  startInput: { contextRef: string | undefined; idempotencyKey?: string | undefined }; runId: string; now: number;
}): RunRecord {
  return {
    contextRef: startInput.contextRef,
    idempotencyKey: startInput.idempotencyKey,
    status: { id: runId, state: 'running', startedAt: now, updatedAt: now, endedAt: undefined },
    resumable: false,
    lastCancelRequest: undefined,
    cancelListeners: new Set(),
    subscribers: new Set(),
    terminalWaiters: [],
    terminalEndEntry: undefined,
    watchdog: undefined,
    slowRunWatchdog: undefined,
    slowRunSuspensions: 0,
    startPromise: undefined,
    finishPromise: undefined,
    retentionTimer: undefined,
  };
}

export function createRunStartAppender({ runs, input, idempotencyIndex, appendEvent }: { input: CreateRunLifecycleInput; runs: Map<string, RunRecord>; idempotencyIndex: Map<string, string>; appendEvent: ReturnType<typeof createRunEventWriter> }) {
  /** `start()`'s phase 2: appends the durable `'start'` entry, rolling back the in-memory record and idempotency-index entry on failure. */
  return async function appendStartOrRollback(runId: string, record: RunRecord, startInput: StartRunInput): Promise<void> {
    if (input.recordRunTiming) record.timing = createRunTiming(record.status.startedAt);
    const startPayload = buildStartPayload({ runId: runId, startInput: startInput });
    const startPromise = appendEvent({ runId, record, event: 'start', data: startPayload }).then(() => undefined);
    record.startPromise = startPromise;
    try {
      await startPromise;
      record.startPromise = undefined;
    } catch (error) {
      runs.delete(runId);
      input.delegatedResultCorrelation?.clearRun({ runId });
      clearIdempotencyIndexEntryIfMatching({ idempotencyIndex: idempotencyIndex, idempotencyKey: startInput.idempotencyKey, runId: runId });
      throw error;
    }
  };
}

/** The record fields that depend on the host's options, for a record entering the run index. */
export type RunRecordExtras = (runId: string) => Pick<RunRecord, 'readSecrets'>;

export function createRunRecordRehydrator({ runs, eventLog, idempotencyIndex, trackTerminalRun, recordExtras }: { runs: Map<string, RunRecord>; eventLog: EventLog; idempotencyIndex: Map<string, string>; trackTerminalRun: ReturnType<typeof createTerminalRunTracker>; recordExtras: RunRecordExtras }) {
  /**
   * Restores one run into the in-memory index from its durable log. Returns what the caller must do
   * about it: `'skipped'` for a run already resident or with no usable log, otherwise whether the
   * restored run was already terminal.
   */
  return async function rehydrateOne(runId: string): Promise<'skipped' | 'terminal' | 'non-terminal'> {
    if (runs.has(runId)) return 'skipped';
    const replay = await eventLog.replay({ runId: runId, afterCursor: null });
    if (replay.kind !== 'ok' || replay.entries.length === 0) return 'skipped';

    const { record, idempotencyKey, terminalAt } = rehydratedRunRecord(runId, replay.entries);
    runs.set(runId, Object.assign(record, recordExtras(runId)));
    if (idempotencyKey !== undefined) idempotencyIndex.set(idempotencyKey, runId);
    // `eventLog.listRunIds()` returns every run id the durable log has ever seen, with no bound of
    // its own — without this, a restart would re-populate `runs` with the daemon's entire terminal
    // run history on every boot, reproducing the same unbounded growth this module now guards
    // against at runtime. `listRunIdsToRestore`, where a log has it, leaves the old ones out.
    if (terminalAt === undefined) {
      // The restart itself is known even when no incident reporter is configured.
      record.lastFailure = interruptionEvidence(runId, undefined).failure;
      return 'non-terminal';
    }
    trackTerminalRun(runId, record, terminalAt);
    return 'terminal';
  };
}

/**
 * The runs a boot has to read back. A run that ended before the retention window would be evicted
 * as soon as it was restored, so a log that can tell leaves it out. When eviction also drops a
 * run's stored events, every run is read: that eviction is what removes the old ones.
 */
function runIdsToRestore({ eventLog, terminalRetentionMs, dropEventsOnEviction }: { eventLog: EventLog; terminalRetentionMs: number; dropEventsOnEviction: boolean | undefined }): Promise<readonly string[]> {
  if (dropEventsOnEviction === true || eventLog.listRunIdsToRestore === undefined) return eventLog.listRunIds({});
  return eventLog.listRunIdsToRestore({ endedBefore: Date.now() - terminalRetentionMs });
}

function interruptionEvidence(runId: string, reporter: NonNullable<Parameters<RunLifecycle['rehydrate']>[1]>['reporter']) {
  const message = 'The server restarted before the run finished.';
  const code = 'RUN_INTERRUPTED';
  const step = 'Close interrupted run after restart';
  const id = reporter && orFallbackSync({
    work: () => reporter.record({ error: { code, message, runId }, step, operation: 'daemon.run.rehydrate' },
      { attributes: { 'agent.run.id': runId } }).errorId,
    fallback: undefined, step,
  });
  const reference = isIncidentId(id) && id !== UNAVAILABLE_ERROR_ID ? id : undefined;
  return { failure: { code, runId, vendorMessage: formatIncidentCopy({ message, reference }) } };
}

export function createRunRehydrateMethod({ eventLog, terminalRetentionMs, dropEventsOnEviction, rehydrateOne, getLifecycle }: { eventLog: EventLog; terminalRetentionMs: number; dropEventsOnEviction: boolean | undefined; rehydrateOne: ReturnType<typeof createRunRecordRehydrator>; getLifecycle: () => RunLifecycle }): RunLifecycle["rehydrate"] {
  let hydration: Promise<void> | null = null;
  return async function rehydrate(_args, { reporter } = {}): Promise<void> {
    if (hydration) return hydration;
    hydration = (async () => {
      const rehydratedNonTerminalRunIds: string[] = [];
      for (const runId of await runIdsToRestore({ eventLog, terminalRetentionMs, dropEventsOnEviction })) {
        if (await rehydrateOne(runId) === 'non-terminal') {
          rehydratedNonTerminalRunIds.push(runId);
        }
      }

      // A process restart cannot retain an in-memory child process or cancellation listener.
      // Persist an honest terminal outcome instead of advertising an orphaned run as still live.
      for (const runId of rehydratedNonTerminalRunIds) {
        const required = { runId, status: 'failed' as const, code: null, signal: null, resumable: true };
        if (reporter) await getLifecycle().finish(required, interruptionEvidence(runId, reporter));
        else await getLifecycle().finish(required);
      }
    })();
    return hydration;
  };
}

export function createRunStartMethod({ idempotencyIndex, requireRun, runs, appendStartOrRollback, handleInactivityTimeout, slowRunThresholdMs, handleSlowRunNotice, recordExtras }: { recordExtras: RunRecordExtras; idempotencyIndex: Map<string, string>; requireRun: ReturnType<typeof createRunLookup>; runs: Map<string, RunRecord>; appendStartOrRollback: ReturnType<typeof createRunStartAppender>; handleInactivityTimeout: ReturnType<typeof createInactivityTimeoutHandler>; slowRunThresholdMs: number | undefined; handleSlowRunNotice: ReturnType<typeof createSlowRunNoticeHandler> }): RunLifecycle["start"] {
  return async function start(requiredArgs: Pick<StartRunInput, "contextRef">, optionalArgs: Pick<StartRunInput, "agentId" | "idempotencyKey" | "runId" | "inactivityTimeoutMs" | "watchdog"> = {}): Promise<StartRunResult> {
    const startInput: StartRunInput = { ...requiredArgs, ...optionalArgs };
    // Synchronous on purpose: `resolveIdempotentReplayRunId` does no I/O, and the common case
    // (no idempotencyKey, or a fresh one) must reach `runs.set()` below in the same synchronous
    // turn as this call — not after even one microtask tick — so a caller that races `finish()`
    // in immediately after `start()` (before ever awaiting it) still finds the record `finish()`
    // needs. Wrapping this check in its own `await`ed async function previously broke exactly
    // that: an `async function` always defers its continuation by a microtask even when its body
    // never itself awaits, which shifted `runs.set()` behind the racing `finish()` call.
    const existingRunId = resolveIdempotentReplayRunId({ idempotencyIndex: idempotencyIndex, idempotencyKey: startInput.idempotencyKey });
    // Preserve the legacy fallback: an empty replay ID starts a fresh, usable run.
    if (existingRunId) {
      const existing = requireRun(existingRunId);
      await existing.startPromise;
      return { run: toPublicStatus(existing), started: false };
    }

    const runId = startInput.runId ?? randomUUID();
    if (runs.has(runId)) {
      throw new Error(`RunLifecycle: run "${runId}" already exists`);
    }

    const record = Object.assign(buildNewRunRecord({ startInput, runId, now: Date.now() }), recordExtras(runId));
    runs.set(runId, record);
    registerIdempotencyKeyIfPresent({ idempotencyIndex: idempotencyIndex, idempotencyKey: startInput.idempotencyKey, runId: runId });

    await appendStartOrRollback(runId, record, startInput);

    armWatchdogIfConfigured({ record: record, timeoutMs: startInput.inactivityTimeoutMs, onTimeout: (expiry) => {
      // A stop requested by the owner retains its own outcome.
      if (record.lastCancelRequest !== undefined || record.finishPromise !== undefined) return;
      record.watchdogExpiry = expiry ?? { completed: false };
      void handleInactivityTimeout(runId, expiry);
    } }, startInput.watchdog);
    armSlowRunWatchdogIfConfigured({ record: record, timeoutMs: slowRunThresholdMs, onTimeout: () => {
      void handleSlowRunNotice(runId);
    } });

    return { run: toPublicStatus(record), started: true };
  };
}
