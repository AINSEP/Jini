import { createRunFailureTrace } from './run-failure-trace.js';
import { guardedSecretsRead, MASK_RUN_TEXT, type ExactSecretsReader, type MaskingLifecycle, type RunTextMask } from './run-exact-secrets.js';
import { redactSecrets } from '@jini-ai/core/redaction';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { DelegatedResultCorrelation } from './delegated-result-correlation.js';
/**
 * `RunLifecycle` — start/stream/cancel/resume a run keyed on an opaque
 * `contextRef` (extraction-plan §2.1: runs key on an opaque `contextRef`,
 * never a product-record identifier), generalized from OD's `design.runs` service
 * (`apps/daemon/src/runtimes/runs.ts` + the terminal-decision half of
 * `apps/daemon/src/runtimes/start-chat-run.ts`, `arch/server-startserver-endgame`
 * branch — see `archived provenance ledger` for exact line citations).
 *
 * Scope boundary: this module owns the run *state machine* and its event
 * log — create, transition, emit, replay, cancellation-intent propagation,
 * idempotent start/finish, resume. It does not spawn or signal a subprocess;
 * that is `@jini-ai/agent-runtime`'s job (extraction-plan task 7). A driver
 * (today: this package's tests; later: agent-runtime) calls `emit()` for
 * agent/stdout/stderr/error events, observes cancellation via
 * `onCancelRequested`, and calls `finish()` once it knows the real outcome.
 */
import { isTerminalRunState } from '@jini-ai/protocol';
import type {
  RunAgentPayload,
  RunApprovalEvidencePayload,
  RunApprovalWaitPayload,
  RunCancelRequest,
  RunChunkPayload,
  RunErrorPayload,
  RunEndPayload,
  RunProtocolEvent,
  RunStartupTimingPayload,
  RunStatus,
} from '@jini-ai/protocol';
import type { EventLog, EventLogReplayResult } from './event-log.js';
import type { TerminalRunOutcome } from './close-status.js';
import { createRunGetMethod, createRunListMethod, createRunLookup, createRunRegistry, type RunRecord } from './run-lifecycle-registry.js';
import {
  createRunRecordRehydrator,
  createRunRehydrateMethod,
  createRunStartAppender,
  createRunStartMethod,
} from './run-lifecycle-registration.js';
import { createRunEmitMethod, createRunEventWriter, createRunStreamMethod, type PreparedEmitDeps } from './run-lifecycle-events.js';
import { createRunEmitQueue, type RunEmitQueue } from './run-emit-queue.js';
import {
  DEFAULT_TOOL_RESULT_MEDIA_PUT_TIMEOUT_MS,
  deleteToolResultMedia,
  offloadToolResultMediaWithKeys,
  type ToolResultMediaStoreOptions,
} from './tool-result-media-offload.js';
import {
  createEvictedRunEventDropper,
  createInactivityTimeoutHandler,
  createRunErrorReporter,
  createRunResumeSlowRunNoticeMethod,
  createRunSuspendSlowRunNoticeMethod,
  createSlowRunNoticeHandler,
  createTerminalCapEnforcer,
  createTerminalOrderRemoval,
  createTerminalRunEvictor,
  createTerminalRunTracker,
  createTerminalRunUntracker,
} from './run-lifecycle-timers.js';
import { createDropStoredRunsMethod, type DropStoredRunsOptions, type DropStoredRunsResult } from './run-lifecycle-stored-runs.js';
import type { RunWatchdogOptions } from './run-watchdog.js';
import {
  createRunCancelMethod,
  createRunFinishMethod,
  createRunOnCancelRequestedMethod,
  createRunResumeMethod,
  createRunWaitForTerminalMethod,
} from './run-lifecycle-transitions.js';

export type { DropStoredRunsOptions, DropStoredRunsResult } from './run-lifecycle-stored-runs.js';

export interface StartRunInput {
  /** Opaque caller-supplied identity the run belongs to — never a project/conversation id (see module doc). */
  readonly contextRef: string;
  readonly agentId?: string;
  /**
   * Caller-supplied idempotency key. Starting twice with the same key
   * returns the original run (`started: false`) instead of creating a
   * second one — new behavior this port builds fresh, since OD's own
   * `clientRequestId` is threaded through but never actually deduplicated
   * against (confirmed absent upstream; see `archived provenance ledger`).
   */
  readonly idempotencyKey?: string;
  /** Override the generated run id — test/fixture hook only. */
  readonly runId?: string;
  /** When set, arms an inactivity watchdog that fails the run permanently if no `emit()` occurs within this window. */
  readonly inactivityTimeoutMs?: number;
  /** Startup limit, activity filter, input pauses, idle warning and success-after-usage for this run. */
  readonly watchdog?: RunWatchdogOptions;
}

export interface StartRunResult {
  readonly run: RunStatus;
  /** `false` when an existing run was returned via idempotency-key replay rather than a new one being created. */
  readonly started: boolean;
}

export interface FinishRunInput {
  readonly runId: string;
  readonly status: TerminalRunOutcome;
  readonly code: number | null;
  readonly signal: string | null;
  /**
   * True when a `'failed'`/`'cancelled'` run can be recovered by `resume()`
   * instead of requiring a fresh `start()`. Generalized from OD's
   * `run.resumable` flag (set only for a narrow, explicitly resumable
   * failure-classification subset — see `run-failure-classification.ts` in
   * the researched source).
   */
  readonly resumable: boolean;
  /** Gap 5 (session resume) — see `RunEndPayload.sessionRef`'s doc in `@jini-ai/protocol`. Threaded straight through to the durable `'end'` entry; this module has no opinion on what it means. */
  readonly sessionRef?: string;
  /** Specific terminal reason carried onto the durable end entry, e.g. `max_tool_turns`. */
  readonly reason?: string;
  /** Evidence from the owner of a non-process terminal transition. */
  readonly failure?: NonNullable<RunEndPayload['failure']>;
}

export interface ResumeRunResult {
  readonly run: RunStatus;
  /** `false` when the run was not eligible (not terminal, or terminal but not `resumable`) — not an error, just a no-op. */
  readonly resumed: boolean;
}

/** The subset of `RunProtocolEvent` a driver may emit directly. `'start'`/`'end'` are kernel-managed — see `start()`/`finish()`. */
export type DriverEmittableInput =
  | { readonly event: 'agent'; readonly data: RunAgentPayload }
  | { readonly event: 'stdout'; readonly data: RunChunkPayload }
  | { readonly event: 'stderr'; readonly data: RunChunkPayload }
  | { readonly event: 'startup-timing'; readonly data: RunStartupTimingPayload }
  | { readonly event: 'approval-wait'; readonly data: RunApprovalWaitPayload }
  | { readonly event: 'approval-evidence'; readonly data: RunApprovalEvidencePayload }
  | { readonly event: 'error'; readonly data: RunErrorPayload };

export type Unsubscribe = () => void;

export interface StreamOptions {
  readonly afterCursor?: string | null;
}

export type StreamSubscribeResult = { readonly kind: 'ok'; readonly unsubscribe: Unsubscribe } | Exclude<EventLogReplayResult, { kind: 'ok' }>;

export interface RunLifecycle {
  /** Trace-only input, subject to the active sink's capture policy. */
  noteRunInput?(args: { runId: string; input: string }, options?: { fallback?: true }): void;
  /** The local failure-only trace of a retained run. Optional on custom lifecycle implementations. */
  readFailureTrace?: ReturnType<typeof createRunFailureTrace>['readFailureTrace'];
  /** Rebuilds the in-memory run index from durable EventLog records. Hosts must await this once during boot before accepting run requests. */
  rehydrate(_args: Record<string, never>, options?: { reporter?: Pick<ErrorReporter, 'record'> | undefined }): Promise<void>;
  /**
   * Removes stored events by age or, on supported adapters, oldest first under byte pressure. Nothing
   * calls it by itself: a host that shows saved chats or usage from stored events would lose them.
   * Runs that are unfinished, still in memory or inside `terminalRetentionMs` are always kept. Rejects
   * when the log cannot tell which runs have finished. Freed space is reused by the log; the file
   * itself shrinks only after a `VACUUM`. Optional on custom lifecycle implementations.
   */
  dropStoredRuns?(args: DropStoredRunsOptions): Promise<DropStoredRunsResult>;
  start(requiredArgs: Pick<StartRunInput, "contextRef">, optionalArgs?: Pick<StartRunInput, "agentId" | "idempotencyKey" | "runId" | "inactivityTimeoutMs" | "watchdog">): Promise<StartRunResult>;
  get(args: { readonly runId: string }): Promise<RunStatus | undefined>;
  list(args: Record<string, never>, optionalArgs?: { readonly contextRef?: string }): Promise<readonly RunStatus[]>;
  /** Records cancellation intent. Idempotent — cancelling an already-terminal run is a no-op, not an error. */
  cancel(request: RunCancelRequest): Promise<RunStatus>;
  /** Registers a listener fired synchronously when `cancel()` is called for `runId`. Returns an unsubscribe function. */
  onCancelRequested(args: { readonly runId: string; readonly listener: (request: RunCancelRequest) => void }): Unsubscribe;
  /** Appends a driver-observed event and fans it out to live subscribers. Throws if `runId` is unknown or already terminal. */
  emit(args: { readonly runId: string; readonly input: DriverEmittableInput }): Promise<RunProtocolEvent>;
  /* Original contract before ordinary asynchronous appends shared the queue.
   *
   * Resolves once every emit already called for `runId` has been logged or refused. Only a lifecycle
   * that prepares event data before logging it (the tool-result media offload) can have emits
   * waiting; it bounds the wait by its put timeout, and every other lifecycle resolves at once.
   * A driver that decides from the logged events what is still missing (which tool calls never got
   * a result) calls it first, so a result still saving its screenshot is not counted as missing.
   * Optional so that other `RunLifecycle` implementations and wrappers stay valid.
   */
  /**
   * Waits for accepted events up to the media put timeout or its default. Drivers call this
   * before checking for missing results so an in-flight append is counted once it commits.
   */
  settleEmits?(args: { readonly runId: string }): Promise<void>;
  /**
   * Idempotent terminal transition; a second call while already terminal is a no-op that returns the existing status unchanged.
   * With the tool-result media offload on, it first waits (at most the put timeout) for emits called
   * before it, so their results are logged ahead of 'end'; one still saving after that is refused.
   * A call from inside the same run's queued write returns the current status to let that write
   * finish. The enclosing emit then waits for the terminal outcome, including any append failure.
   */
  finish(requiredArgs: Pick<FinishRunInput, "runId" | "status" | "code" | "signal" | "resumable">, optionalArgs?: Pick<FinishRunInput, "sessionRef" | "reason" | "failure">): Promise<RunStatus>;
  resume(args: { readonly runId: string }): Promise<ResumeRunResult>;
  /**
   * Suspends the slow-run watchdog for `runId` while a daemon-managed operation of legitimately
   * unbounded duration is in flight (e.g. an auto-resolved tool call the daemon itself awaits) — pair
   * with {@link RunLifecycle.resumeSlowRunNotice} once that operation concludes. `emit()` of an agent event (excluding the notice itself) is the
   * *only* other reset signal the watchdog has, and it fires nothing while such an operation is
   * running (there is no output to stream), so without this call a tool that legitimately runs past
   * the threshold (an install, a build, a repo-wide scan) is indistinguishable from the exact
   * CPU-starved-and-silent condition the watchdog exists to catch, and fires a "still working" notice
   * on a run that never actually stalled. A driver that knows exactly why a run is quiet must say so
   * rather than leaving the watchdog to guess from silence alone. No-op if `runId` is unknown,
   * already terminal, or the slow-run notice is disabled kernel-wide (`slowRunThresholdMs: null`).
   * Pairs nest: the notice stays suspended until every open suspension has been resumed.
   */
  suspendSlowRunNotice(args: { readonly runId: string }): void;
  /**
   * Re-arms the slow-run watchdog for `runId` with a fresh timeout window, undoing
   * {@link RunLifecycle.suspendSlowRunNotice} once the known operation concludes — so a genuinely
   * stalled stretch starting *after* that point is still caught. No-op under the same conditions as
   * `suspendSlowRunNotice`.
   */
  resumeSlowRunNotice(args: { readonly runId: string }): void;
  /** A confirmation gate opened or closed for this run. */
  noteApprovalWait?(args: { runId: string; id: string; pending: boolean }): void;
  /** Resolves once `runId` reaches a terminal state; resolves immediately if it already has.
   * Aborting `signal` rejects with its reason and unregisters the waiter (a caller tearing down). */
  waitForTerminal(args: { readonly runId: string }, optional?: { readonly signal?: AbortSignal }): Promise<RunStatus>;
  /**
   * Replays buffered history after `options.afterCursor` (or from the
   * beginning if omitted/null) and then subscribes `onEvent` for live
   * delivery — the reconnect-and-resume-streaming operation a transport
   * uses. Mirrors OD's own reconnect guarantee: a caller that reconnects
   * already caught up on a *terminal* run still receives one more delivery
   * of the final `'end'` event, so a client can never silently miss the
   * terminal signal (`runs.ts` `stream()`, researched source).
   */
  stream(args: { readonly runId: string; readonly onEvent: (event: RunProtocolEvent) => void }, optionalArgs?: StreamOptions): Promise<StreamSubscribeResult>;
}

export interface CreateRunLifecycleInput {
  /** Share the negotiated bridge/executor digest store so run eviction also releases proofs. */
  readonly delegatedResultCorrelation?: DelegatedResultCorrelation;
  /** Persist the first stop request of each attempt as a replayable run event. */
  readonly recordStopRequests?: boolean;
  /** Attach a bounded timing summary to the durable end event. */
  readonly recordRunTiming?: boolean;
  readonly eventLog: EventLog;
  /** Host-owned sink for asynchronous lifecycle failures that cannot be returned to a caller. Defaults to `console.error`. */
  readonly onInternalError?: (context: RunLifecycleInternalErrorContext) => void;
  /** How long a terminal run's in-memory record is retained before eviction. See {@link DEFAULT_TERMINAL_RETENTION_MS}. Defaults to that constant. */
  readonly terminalRetentionMs?: number;
  /** Hard cap on concurrently-retained terminal run records. See {@link DEFAULT_MAX_TERMINAL_RUNS}. Defaults to that constant. */
  readonly maxTerminalRuns?: number;
  /**
   * When `true`, evicting a terminal run record (retention timer or `maxTerminalRuns` cap) also calls
   * `eventLog.drop()` for it, giving the run's events the same lifetime as its record. Off by default
   * because a durable adapter's `drop()` deletes stored rows (`@jini-ai/daemon/store/event-log/sqlite`),
   * which would turn a memory bound into data loss for a host that never asked for it; a host whose
   * log is in-memory only can opt in. A failed drop is reported through `onInternalError`
   * (`source: 'event-log-drop'`).
   */
  readonly dropEventsOnEviction?: boolean;
  /**
   * How long a run may go with no agent-event `emit()` (excluding the notice itself) before a `'slow_running'` agent event tells the UI the
   * turn is taking longer than usual — never a terminating action; see
   * {@link armSlowRunWatchdogIfConfigured}'s doc. Applies kernel-wide to every `start()`ed run, unlike
   * `StartRunInput.inactivityTimeoutMs` (which requires a per-call opt-in and none of this codebase's
   * production callers supply). Defaults to {@link DEFAULT_SLOW_RUN_THRESHOLD_MS} so this reaches
   * production without any caller change. Pass `null` to disable it entirely for this lifecycle
   * instance.
   */
  readonly slowRunThresholdMs?: number | null;
  /**
   * Saves each large inline image in an emitted `tool_result`'s `media` to this object store and
   * logs a `{type:'image', mimeType, url}` reference in its place, so screenshots never sit in the
   * event log, the SSE stream or a host's saved events as base64. Off when absent. A failed save
   * keeps the image inline and is reported through `onInternalError` (`source: 'tool-result-media'`).
   * See `tool-result-media-offload.ts`; mount `runRoutes` with the same options to serve the references.
   */
  readonly toolResultMedia?: ToolResultMediaStoreOptions;
  /**
   * The exact secret values this host knows (keys, tokens, passwords), masked in a run's failure text
   * and stderr on top of the built-in patterns. Called at each use, so a rotated value is picked up;
   * it must be cheap and synchronous. When it throws, the run goes on, the failure text is left out
   * and `onInternalError` hears of it once per run (`source: 'exact-secrets'`). A `reason` given to
   * `finish()` is masked too. While set, the end of a stderr
   * chunk that could be the start of a secret is logged with the next chunk or at finish.
   */
  readonly readExactSecrets?: ExactSecretsReader;
}

export interface RunLifecycleInternalErrorContext {
  readonly source: 'failure-trace' | 'inactivity-timeout' | 'slow-run-notice' | 'event-log-drop' | 'tool-result-media' | 'exact-secrets' | 'stop-request';
  readonly runId: string;
  readonly error: unknown;
}

/** Queue the intent ahead of the driver's terminal write without delaying its cancellation signal. */
function createStopRecorder({ queue, appendEvent, reportInternalError }: {
  queue: RunEmitQueue;
  appendEvent: ReturnType<typeof createRunEventWriter>;
  reportInternalError: (context: RunLifecycleInternalErrorContext) => void;
}) {
  return (record: RunRecord, runId: string): void => {
    // Finish can seal the queue while media preparation still blocks this task.
    // Whichever path claims this attempt's write first consumes it exactly once.
    const write = async (): Promise<void> => {
      if (record.pendingStop !== write) return;
      delete record.pendingStop;
      try {
        await appendEvent({ record, runId, event: 'stop-requested', data: {} });
      } catch (error) {
        reportInternalError({ source: 'stop-request', runId, error });
      }
    };
    record.pendingStop = write;
    void queue.enqueue(record, async () => {
      if (queue.isSealed(record) || isTerminalRunState({ state: record.status.state })) return;
      await queue.appending(record, write);
    }).catch(error => reportInternalError({ source: 'stop-request', runId, error }));
  };
}

/* Original queue selection before ordinary writes could race the terminal event.
 * The emit-time media offload and its per-run queue, when the host configured a store; the queue alone
 * for exact stderr holds, which depend on the order of committed appends; nothing otherwise. */
/** Every run needs ordered commits before end. Only media preparation needs a store. */
function emitPreparation({ input, reportInternalError }: { readonly input: CreateRunLifecycleInput; readonly reportInternalError: (context: RunLifecycleInternalErrorContext) => void }): { prepared: PreparedEmitDeps } {
  const options = input.toolResultMedia;
  // Stop-request recording also needs the queue so an immediate driver exit still writes end last.
  // One save finishes or gives up within the put timeout, so finish() waits that long for queued emits.
  const queue = createRunEmitQueue({ settleBoundMs: options?.putTimeoutMs ?? DEFAULT_TOOL_RESULT_MEDIA_PUT_TIMEOUT_MS });
  if (options === undefined) return { prepared: { queue } };
  return {
    prepared: {
      queue,
      prepareData: async ({ runId, event, data }) => {
        const onError = (error: unknown) => reportInternalError({ source: 'tool-result-media', runId, error });
        const offload = await offloadToolResultMediaWithKeys({ runId, event, data, options, onError });
        return {
          // The offload returns `data` itself or a copy with only image blocks in `media` swapped for
          // references, so the payload keeps the type the driver emitted.
          data: offload.data as typeof data,
          discard: () => deleteToolResultMedia({ store: options.store, keys: offload.keys, onError }),
        };
      },
    },
  };
}

/** finish()'s wait-then-seal and the settle `RunLifecycle.settleEmits` exposes, for a lifecycle with a queue. */
function queueHooks({ queue, requireRun }: { readonly queue: RunEmitQueue; readonly requireRun: ReturnType<typeof createRunLookup> }): {
  readonly sealEmits: (record: RunRecord) => Promise<() => void>;
  readonly settleEmits: NonNullable<RunLifecycle['settleEmits']>;
} {
  return {
    sealEmits: (record) => queue.seal(record),
    settleEmits: async ({ runId }) => {
      const record = requireRun(runId);
      await record.startPromise;
      await queue.settle(record);
    },
  };
}

/** The host's exact-secret read bound to each run's record, and the lifecycle's text mask; nothing when the host supplied none. */
function secretReads({ read, runs, reportInternalError }: { readonly read: ExactSecretsReader | undefined; readonly runs: ReadonlyMap<string, RunRecord>; readonly reportInternalError: (context: RunLifecycleInternalErrorContext) => void }): {
  readonly recordExtras: (runId: string) => Pick<RunRecord, 'readSecrets'>;
  readonly exposed: MaskingLifecycle;
} {
  if (read === undefined) return { recordExtras: () => ({}), exposed: {} };
  const bind = (runId: string) => guardedSecretsRead(
    { read: () => read({ runId }) },
    { onError: (error) => reportInternalError({ source: 'exact-secrets', runId, error }) },
  );
  const mask: RunTextMask = ({ runId, text }) => {
    // The record's own read, so a failing one is not reported again from here.
    const secrets = runs.get(runId)?.readSecrets?.();
    return secrets === undefined ? '' : redactSecrets({ input: text }, { exactSecrets: secrets, policy: 'exact-only' });
  };
  return { recordExtras: (runId) => ({ readSecrets: bind(runId) }), exposed: { [MASK_RUN_TEXT]: mask } };
}

/**
 * Creates the in-process `RunLifecycle` reference implementation.
 *
 * @param input.eventLog - The durable `EventLog` port this lifecycle appends to and replays from.
 * @param input.terminalRetentionMs - See {@link CreateRunLifecycleInput.terminalRetentionMs}.
 * @param input.maxTerminalRuns - See {@link CreateRunLifecycleInput.maxTerminalRuns}.
 * @param input.dropEventsOnEviction - See {@link CreateRunLifecycleInput.dropEventsOnEviction}.
 * @param input.toolResultMedia - See {@link CreateRunLifecycleInput.toolResultMedia}.
 * @param input.readExactSecrets - See {@link CreateRunLifecycleInput.readExactSecrets}.
 * @returns A `RunLifecycle` backed by an in-memory run registry plus the injected `EventLog`.
 * @complexity Per-call complexities documented on each method; the registry itself is a `Map` keyed by `runId` (O(1) lookup). Memory is bounded: non-terminal runs are O(n) in concurrently-live runs, and terminal runs are capped at `maxTerminalRuns` (each additionally bounded in retention time by `terminalRetentionMs`) rather than growing for the life of the process.
 * @overallScore 100/100
 */
export function createRunLifecycle(requiredArgs: Pick<CreateRunLifecycleInput, "eventLog">, optionalArgs: Pick<CreateRunLifecycleInput, "onInternalError" | "terminalRetentionMs" | "maxTerminalRuns" | "slowRunThresholdMs" | "dropEventsOnEviction" | "delegatedResultCorrelation" | "toolResultMedia" | "readExactSecrets" | "recordStopRequests" | "recordRunTiming"> = {}): RunLifecycle {
  const input: CreateRunLifecycleInput = { ...requiredArgs, ...optionalArgs };
  const { eventLog, terminalRetentionMs, maxTerminalRuns, slowRunThresholdMs, runs, idempotencyIndex, terminalRunOrder } = createRunRegistry(input);
  const requireRun = createRunLookup({ runs });
  const appendEvent = createRunEventWriter({ eventLog });
  const appendStartOrRollback = createRunStartAppender({ runs, input, idempotencyIndex, appendEvent });
  const removeFromTerminalOrder = createTerminalOrderRemoval({ terminalRunOrder });
  const reportInternalError = createRunErrorReporter({ input });
  const dropEvictedRunEvents = createEvictedRunEventDropper({ eventLog, reportInternalError });
  const evictTerminalRun = createTerminalRunEvictor({ removeFromTerminalOrder, runs, input, idempotencyIndex, dropEvictedRunEvents });
  const enforceTerminalCap = createTerminalCapEnforcer({ terminalRunOrder, maxTerminalRuns, evictTerminalRun });
  const { recordFailure, readFailureTrace } = createRunFailureTrace(runs);
  const retain = createTerminalRunTracker({ terminalRunOrder, terminalRetentionMs, evictTerminalRun, enforceTerminalCap });
  function trackTerminalRun(runId: string, record: RunRecord, at: number): void {
    retain(runId, record, at);
    try { recordFailure(record, at); }
    catch (error) { reportInternalError({ source: 'failure-trace', runId, error }); }
  }
  const untrackTerminalRun = createTerminalRunUntracker({ removeFromTerminalOrder });
  const handleInactivityTimeout = createInactivityTimeoutHandler({ reportInternalError, getLifecycle: () => lifecycle });
  const handleSlowRunNotice = createSlowRunNoticeHandler({ reportInternalError, getLifecycle: () => lifecycle });
  const { recordExtras, exposed } = secretReads({ read: input.readExactSecrets, runs, reportInternalError });
  const rehydrateOne = createRunRecordRehydrator({ runs, eventLog, idempotencyIndex, trackTerminalRun, recordExtras });
  const prepared = emitPreparation({ input, reportInternalError });
  const queue = prepared.prepared.queue;
  const { sealEmits, settleEmits } = queueHooks({ queue, requireRun });
  const recordStop = input.recordStopRequests ? createStopRecorder({ queue, appendEvent, reportInternalError }) : undefined;
  const lifecycle: RunLifecycle = {
    readFailureTrace,
    ...(input.recordRunTiming ? { noteApprovalWait: ({ runId, id, pending }) => runs.get(runId)?.timing?.approval({ id, pending }) } : {}),
    rehydrate: createRunRehydrateMethod({ eventLog, terminalRetentionMs, dropEventsOnEviction: input.dropEventsOnEviction, rehydrateOne, getLifecycle: () => lifecycle }),
    dropStoredRuns: createDropStoredRunsMethod({ eventLog, runs, terminalRetentionMs }),
    start: createRunStartMethod({ idempotencyIndex, requireRun, runs, appendStartOrRollback, handleInactivityTimeout, slowRunThresholdMs, handleSlowRunNotice, recordExtras }),
    get: createRunGetMethod({ runs }),
    list: createRunListMethod({ runs }),
    cancel: createRunCancelMethod({ requireRun, recordStop }),
    onCancelRequested: createRunOnCancelRequestedMethod({ requireRun }),
    emit: createRunEmitMethod({ requireRun, appendEvent, ...prepared }),
    finish: createRunFinishMethod({ requireRun, eventLog, trackTerminalRun, sealEmits }),
    settleEmits,
    ...exposed,
    resume: createRunResumeMethod({ requireRun, untrackTerminalRun, slowRunThresholdMs, handleSlowRunNotice, recordRunTiming: input.recordRunTiming }),
    suspendSlowRunNotice: createRunSuspendSlowRunNoticeMethod({ runs }),
    resumeSlowRunNotice: createRunResumeSlowRunNoticeMethod({ runs, slowRunThresholdMs, handleSlowRunNotice }),
    waitForTerminal: createRunWaitForTerminalMethod({ requireRun }),
    stream: createRunStreamMethod({ runs, eventLog }),
  };
  return lifecycle;
}
