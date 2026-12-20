import { upcomingRoutineOccurrences } from './occurrences.js';
import { DEFAULT_ROUTINE_GRACE_MS } from './missed-slots.js';
/**
 * `RoutineService` — a multi-routine scheduler: a list of user-defined routines, each with its
 * own schedule, that fires a host-registered run handler. Schedule kinds covered: hourly (every
 * hour at minute M), daily (HH:MM in timezone), weekdays (Mon-Fri at HH:MM in timezone), weekly
 * (one weekday at HH:MM in timezone), once (a single instant) and cron (a 5-field expression in
 * timezone) — see {@link ./schedule.js} and {@link ./cron.js} for the DST-safe wall-clock math
 * behind `nextRunAtForSchedule`. The run handler is host-owned: it is responsible for whatever
 * "firing a routine" means to a given consumer (project/conversation creation and dispatch into a
 * chat run, for OD) — this engine has no opinion on that, matching `RunLifecycle`'s existing
 * precedent for a kernel-owned, storage-injected service with a host-supplied driver.
 *
 * Ported from OD's `apps/daemon/src/routines.ts` (726 lines) per the porting proposal
 * (`ADS-memory/reports/proposals/PROP-http-route-packs-automation-routines-2026-07-21.md`,
 * Finding 2): "a genuinely clean, already-portable generic scheduling engine... ready to port
 * today as its own small, well-scoped task." Its only import was `node:crypto`'s `randomUUID`
 * (unchanged here); its `Routine`/`RoutineSchedule` types were already a documented local mirror,
 * not a product coupling (now `./types.js`); its `RoutinePersistence` injected port and
 * `RoutineRunHandler` callback preserve their behavior, with object arguments on the port (see `./types.js`'s doc comments for why
 * `RoutinePersistence` deliberately stays synchronous rather than converted to this package's
 * usual async-port convention). Logic is otherwise unchanged from the OD source — this is a
 * faithful port, not a redesign, per the proposal's own warning against "casually reinventing"
 * the race-safe scheduled-slot claim below.
 */
import { observed, orFallback } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { recordFailureCopy, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { describeErrorForLog } from '@jini-ai/core';
import { randomUUID } from 'node:crypto';
import { createTimeoutScheduler, type SchedulerPort } from '../scheduler.js';
import { RoutineActiveError, RoutinePausedError, RoutineSlotPendingError, ScheduledRunPersistenceError } from './routine-errors.js';
import { DurableScheduler, claimStrategy, type RoutineRunAttempt } from './durable-scheduler.js';
import type { DurableRoutine, ReconcileReason, RoutineDurablePersistence, RoutineAgentPauseGate } from './types.js';
import type { RoutineStore } from './routine-store.js';
import { GenericRoutineRunner, type GenericRunInput } from './generic-runner.js';
import { RoutineDelivery } from './delivery.js';
import { RoutineHandlerRegistry, routineJobKind, type RoutineDeliveryPort, type RoutineJobHandler } from './handlers.js';
import type { ToolSpendApproval } from '@jini-ai/core';
import { nextRunAtForSchedule } from './schedule.js';
import type {
  Routine,
  RoutinePersistence,
  RoutineRun,
  RoutineRunHandler,
  RoutineRunHandlerStart,
  RoutineRunTrigger,
} from './types.js';

interface ScheduledTimer {
  timer: () => void;
  fireAt: Date;
}

function clearRoutinePlaceholderId(value?: string): string {
  return value?.startsWith('routine-pending-') ? '' : value ?? '';
}

export interface RoutineServiceOptions {
  maxConcurrentRuns?: number;
  maxConcurrentRunsByKind?: Readonly<Record<string, number>>;
  now?: () => number; monotonicNow?: () => number; newId?: () => string; timers?: SchedulerPort; holderId?: string;
  holderVersion?: number;
  graceMs?: number; maxArmMs?: number; leaseTtlMs?: number;
  policy?: { activeSlotVisibility?: 'diagnostic-only'; catchUpOnAssistantEnable?: boolean };
  log?: (code: string, detail: unknown) => void;
  reporter?: Pick<ErrorReporter, 'record'>;
  onInterrupted?: (required: { runs: RoutineRun[] }, optional: Record<string, never>) => Promise<void>;
}

type ResolvedServiceOptions = Required<Omit<RoutineServiceOptions, 'holderId' | 'holderVersion' | 'reporter' | 'maxConcurrentRuns' | 'maxConcurrentRunsByKind'>> & {
  holderId: string | undefined;
};

/** The scheduler supplies safe copy and a class label. Keep the reference intact: a second
 * redaction pass can mistake its digits for a payment card.
 *
 * The scheduler used to redact again in its default `log` sink. Even when callers pass a constant
 * code and an already-described detail, both would still go through the shared redactor, since an
 * injected caller may pass anything. */
function defaultRoutineLog(): NonNullable<RoutineServiceOptions['log']> {
  const { error: writeError } = createConsoleLogger({ prefix: '[@jini-ai/daemon]' });
  return (message, detail) => {
    const meta = typeof detail === 'string' ? { label: detail } : { detail };
    writeError({ message }, { meta });
  };
}

/** Destructuring-default semantics: `undefined` falls back, everything else (including `null`) passes through; the fallback is only evaluated when used. */
function resolveClockOptions({
  now = Date.now, monotonicNow = () => performance.now(), newId = randomUUID,
  timers = createTimeoutScheduler({}, {}),
}: RoutineServiceOptions) {
  return { now, monotonicNow, newId, timers };
}

function resolveServiceOptions(options: RoutineServiceOptions): ResolvedServiceOptions {
  const {
    holderId, graceMs = DEFAULT_ROUTINE_GRACE_MS, maxArmMs = 300_000, leaseTtlMs = 90_000,
    policy = {}, log = defaultRoutineLog(), onInterrupted = async () => {},
  } = options;
  return { ...resolveClockOptions(options), holderId, graceMs, maxArmMs, leaseTtlMs, policy, log, onInterrupted };
}

export class RoutineService {
  private timers = new Map<string, ScheduledTimer>();
  private inflight = new Map<string, Promise<RoutineRunHandlerStart>>();
  private runHandler: RoutineRunHandler | null = null;
  private started = false;
  private active = new Map<string, string>();
  private readonly legacySlots = new Set<string>();
  private readonly durable: DurableScheduler | undefined;
  private readonly holderId: string | undefined;
  private readonly timerPort: SchedulerPort;
  private readonly report: NonNullable<RoutineServiceOptions['log']>;
  private readonly reporter: RoutineServiceOptions['reporter'];

  private readonly persistence: RoutinePersistence;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly agentPauseGate: RoutineAgentPauseGate | undefined;
  private readonly store: Pick<RoutineStore, 'setEnabled'> | undefined;
  private readonly jobs: GenericRoutineRunner;
  private readonly delivery: RoutineDelivery;
  private readonly concurrency: { total: number; byKind: Readonly<Record<string, number>> };
  private warnedOnceWithoutStore = false;
  /**
   * `store` is the routine store's own update path. When given, a `once` routine is disabled
   * through it after its run succeeds, with the revision the run fired at, so an edit made while
   * the run was going wins. Without it a finished once routine stays enabled, but it can never
   * fire again: its next run is `null` after its instant. The first time a once routine is
   * scheduled without `store`, the service logs `ROUTINES_ONCE_WITHOUT_STORE` once, naming the fix.
   * `store` stays optional so hosts with no once routines need not pass it.
   */
  constructor(
    { persistence, agentPauseGate, store, handlers, delivery, approveSpend, runHandler }: {
      readonly persistence: RoutinePersistence; readonly agentPauseGate?: RoutineAgentPauseGate;
      readonly store?: Pick<RoutineStore, 'setEnabled'>;
      readonly handlers?: readonly RoutineJobHandler<any>[];
      readonly delivery?: RoutineDeliveryPort | undefined;
      readonly approveSpend?: ToolSpendApproval;
      readonly runHandler?: RoutineRunHandler;
    },
    options: RoutineServiceOptions = {},
  ) {
    const opts = resolveServiceOptions(options);
    this.persistence = persistence;
    this.agentPauseGate = agentPauseGate;
    this.store = store;
    this.now = opts.now;
    this.newId = opts.newId;
    this.timerPort = opts.timers;
    this.report = opts.log;
    this.reporter = options.reporter;
    this.holderId = opts.holderId;
    this.runHandler = runHandler ?? null;
    this.concurrency = { total: options.maxConcurrentRuns ?? 16, byKind: options.maxConcurrentRunsByKind ?? {} };
    this.delivery = new RoutineDelivery({
      persistence, delivery, now: this.now, timers: this.timerPort,
      owned: () => !this.durable || this.leaseState() === 'owner',
      disableOnce: (routine) => this.disableFinishedOnce(routine),
      report: (failure) => this.reportFailure({ failure, step: 'Deliver routine result', message: 'Could not deliver the routine result.' }),
    });
    this.jobs = new GenericRoutineRunner({
      registry: new RoutineHandlerRegistry(handlers), persistence, delivery: this.delivery,
      now: this.now, timers: this.timerPort, approveSpend,
      disableOnce: (routine) => this.disableFinishedOnce(routine),
    });
    if ('claimDueSlot' in persistence) this.durable = this.buildDurable(persistence as RoutineDurablePersistence, opts, options.holderVersion);
  }

  private buildDurable(persistence: RoutineDurablePersistence, opts: ResolvedServiceOptions, holderVersion?: number): DurableScheduler {
    const { now, monotonicNow, newId, timers, holderId, graceMs, maxArmMs, leaseTtlMs, policy, log, onInterrupted } = opts;
    if (!holderId) throw new Error('Durable routines require holderId');
    return new DurableScheduler({ persistence, holderVersion,
      now, monotonicNow, newId, timers, holderId, graceMs, maxArmMs, leaseTtlMs, log, onInterrupted: async (input, optional) => {
        try { await onInterrupted(input, optional); }
        finally { this.delivery.resume(); }
      }, reporter: this.reporter,
      policy: { activeSlotVisibility: policy.activeSlotVisibility ?? 'diagnostic-only',
        catchUpOnAssistantEnable: policy.catchUpOnAssistantEnable ?? false },
      fireSlot: (id, options) => this.start_(id, 'scheduled', options),
      pendingRunIds: () => [...this.active.values(), ...this.jobs.activeRunIds()],
      leadMs: (routine) => this.jobs.leadMs(routine),
      onLeaseLost: () => { this.delivery.stop(); this.jobs.cancelAll(); },
      onRoutineScheduled: (routine) => this.warnIfOnceWithoutStore(routine),
    });
  }

  /** One warning per service: a once routine without `store` stays enabled after it runs. */
  private warnIfOnceWithoutStore(routine: Routine): void {
    if (this.store || this.warnedOnceWithoutStore || routine.schedule.kind !== 'once') return;
    this.warnedOnceWithoutStore = true;
    const detail = `Routine ${routine.id} runs once, but RoutineService was created without \`store\`, so the routine stays `
      + 'enabled after it runs. Fix: pass the routine store, new RoutineService({ persistence, store }).';
    void orFallback({ work: () => this.report('ROUTINES_ONCE_WITHOUT_STORE', detail), step: 'Log routine setup warning', fallback: undefined });
  }

  upcoming({ horizonMs, limit = 256, matches = () => true, from = this.now() }: {
    horizonMs: number; limit?: number; matches?: (channels: string[]) => boolean; from?: number;
  }) {
    return upcomingRoutineOccurrences(this.persistence.list(), {
      now: from, horizonMs, limit, matches, getHandler: kind => this.jobHandler(kind),
    });
  }

  listHandlers() { return this.jobs.registry.list(); }

  jobHandler(kind: string) { return this.jobs.registry.get(kind); }

  validateJob(input: Parameters<RoutineHandlerRegistry['validate']>[0]) { return this.jobs.registry.validate(input); }

  describeRun({ kind, run }: { kind: string; run: Parameters<NonNullable<RoutineJobHandler['describeRun']>>[0] }) {
    return this.jobHandler(kind)?.describeRun?.(run) ?? Promise.resolve(undefined);
  }

  cancelRun({ routineId, runId }: { routineId: string; runId: string }): boolean {
    return this.jobs.cancel(routineId, runId);
  }

  setRunHandler({ handler }: { readonly handler: RoutineRunHandler }, _optional = {}): void {
    this.runHandler = handler;
  }

  start(_args: Record<string, never> = {}, { reason = 'start' }: { reason?: ReconcileReason } = {}): void {
    if (this.durable) { this.durable.start({}, { reason }); return; }
    if (this.started) return;
    this.started = true;
    this.delivery.resume();
    this.rescheduleAll({});
  }

  stop(_args: Record<string, never>, { releaseLease = true } = {}): void {
    this.delivery.stop();
    this.jobs.cancelAll();
    if (this.durable) { this.durable.stop({}, { releaseLease }); return; }
    for (const entry of this.timers.values()) entry.timer();
    this.timers.clear();
    this.started = false;
  }

  rescheduleAll(_args: Record<string, never>): void {
    this.jobs.invalidatePreparation();
    if (this.durable) { observed({ promise: this.durable.reconcile({ reason: 'edit' }, {}) }); return; }
    for (const entry of this.timers.values()) entry.timer();
    this.timers.clear();
    if (!this.started) return;
    for (const routine of this.persistence.list()) {
      this.scheduleRoutine(routine);
    }
  }

  rescheduleOne({ routineId }: { readonly routineId: string }, _optional = {}): void {
    this.jobs.invalidatePreparation(routineId);
    if (this.durable) { this.durable.rescheduleOne({ routineId }, {}); return; }
    const existing = this.timers.get(routineId);
    if (existing) {
      existing.timer();
      this.timers.delete(routineId);
    }
    if (!this.started) return;
    const routine = this.persistence.list().find((r) => r.id === routineId);
    if (routine) this.scheduleRoutine(routine);
  }

  unschedule({ routineId }: { readonly routineId: string }): void {
    if (this.durable) { this.durable.unschedule({ routineId }); return; }
    const existing = this.timers.get(routineId);
    if (existing) {
      existing.timer();
      this.timers.delete(routineId);
    }
  }

  whenReady(_required = {}, _optional = {}): Promise<void> { return this.durable?.whenReady({}, {}) ?? Promise.resolve(); }
  async reconcile({ reason }: { reason: ReconcileReason }, _optional = {}): Promise<void> {
    if (this.durable) await this.durable.reconcile({ reason }, {});
    else this.rescheduleAll({});
    this.delivery.resume();
  }
  leaseState(_required = {}, _optional = {}): 'owner' | 'passive' | 'stopped' {
    return this.durable?.leaseState({}, {}) ?? (this.started ? 'owner' : 'stopped');
  }
  quiesce(_required = {}, _optional = {}): void {
    this.jobs.invalidatePreparation();
    if (this.durable) this.durable.quiesce({}, {}); else this.stop({});
  }
  drainActive(_required = {}, { timeoutMs = 2000 } = {}): Promise<{ drained: boolean; pendingRunIds: string[] }> {
    return this.durable?.drainActive({}, { timeoutMs }) ?? Promise.resolve({ drained: true, pendingRunIds: [] });
  }

  private scheduleRoutine(routine: Routine): void {
    if (!routine.enabled) return;
    this.warnIfOnceWithoutStore(routine);
    const fireAt = nextRunAtForSchedule({ schedule: routine.schedule }, { now: new Date(this.now()) });
    if (!fireAt) return;
    this.scheduleRoutineAt(routine, fireAt);
  }

  private retryScheduledSlot(routineId: string, fireAt: Date, retryAfterMs?: number): void {
    if (!this.started) return;
    const routine = this.persistence.list().find((candidate) => candidate.id === routineId);
    if (!routine?.enabled) return;
    this.scheduleRoutineAt(routine, fireAt, retryAfterMs);
  }

  private scheduleRoutineAt(routine: Routine, fireAt: Date, retryAfterMs?: number): void {
    // setTimeout can't carry past 2^31 ms (~24.8 days); we cap and use a chained re-schedule.
    // Routines fire within hours/days, but a misconfigured "next month" weekly value could
    // otherwise overflow.
    const delay = retryAfterMs ?? Math.max(1_000, Math.min(2_000_000_000, fireAt.getTime() - this.jobs.leadMs(routine) - this.now()));
    const timer = this.timerPort.schedule({ delayMs: delay, callback: () => {
      this.timers.delete(routine.id);
      void orFallback({ work: () => this.runScheduledSlot({ routineId: routine.id, fireAt }), step: 'Reschedule routine', fallback: undefined },
        { observe: ({ error, step }) => this.reportFailure({ failure: error, step, message: 'The routine schedule could not be refreshed.' }) });
    } });
    this.timers.set(routine.id, { timer, fireAt });
  }

  private async runScheduledSlot({ routineId, fireAt }: { routineId: string; fireAt: Date }, _optional = {}): Promise<void> {
    try {
      await this.start_(routineId, 'scheduled', { scheduledSlotAt: fireAt.getTime() });
    } catch (error) {
      if (error instanceof RoutineSlotPendingError) { this.retryScheduledSlot(routineId, fireAt, error.retryAfterMs); return; }
      if (error instanceof RoutinePausedError) {
        // Held slots retain their original due time. The timer backoff keeps a missing handler from spinning.
        this.retryScheduledSlot(routineId, fireAt);
        return;
      }
      const failure = error instanceof ScheduledRunPersistenceError ? error.originalError : error;
      this.reportFailure({ failure, step: 'Run scheduled routine', message: `routine ${routineId} scheduled run failed` });
      if (error instanceof ScheduledRunPersistenceError) { this.retryScheduledSlot(routineId, fireAt); return; }
    }
    // Always reschedule so a single fire keeps the cadence alive.
    this.rescheduleOne({ routineId });
  }

  nextRunAt({ routineId }: { readonly routineId: string }): Date | null {
    if (this.durable) return this.durable.nextRunAt({ routineId });
    return this.timers.get(routineId)?.fireAt ?? null;
  }

  async runNow({ routineId }: { readonly routineId: string }): Promise<RoutineRunHandlerStart> {
    return this.start_(routineId, 'manual', this.durable ? { current: this.durable.claimStrategy({}, {}) } : {});
  }

  /**
   * Wraps a persistence failure as a {@link ScheduledRunPersistenceError} when this attempt was a
   * scheduled fire, so the caller retries the same slot instead of advancing the cadence. Manual
   * fires have no slot to retry and surface the original error unchanged.
   */
  private asPersistenceFailure(attempt: RoutineRunAttempt, error: unknown): unknown {
    const slotAt = attempt.scheduledSlotAt;
    if (slotAt == null) return error;
    return new ScheduledRunPersistenceError({ routineId: attempt.routine.id, slotAt: slotAt, originalError: error });
  }

  /**
   * Tear-down for when the durable routine_run row was never inserted (insertRun threw, or another
   * daemon already won the slot). Prefers the explicit `discardUnstarted` callback when the handler
   * distinguishes the two cases — that one drops the in-memory chat run entirely instead of
   * finalizing it as `canceled`, so duplicate scheduled losers do not surface phantom runs on a run
   * listing. Handlers that do not implement the split still see `discard`.
   */
  private discardUnstartedRun(attempt: RoutineRunAttempt): void {
    const discardUnstarted = attempt.handlerStart.discardUnstarted ?? attempt.handlerStart.discard;
    try {
      discardUnstarted?.();
    } catch (discardError) {
      throw this.asPersistenceFailure(attempt, discardError);
    }
  }

  /**
   * Claims the durable routine_run row for this attempt. Returns `false` when a sibling daemon
   * already won the slot (the in-memory run has been discarded and the caller should just hand the
   * handler's start handle back); throws when the write itself failed.
   */
  private claimRunRow(attempt: RoutineRunAttempt): boolean {
    if (this.durable && attempt.current && !attempt.current()) {
      this.discardUnstartedRun(attempt);
      if (attempt.run.trigger === 'manual') throw new ClientFacingError({ apiError: { code: 'SERVICE_UNAVAILABLE', message: 'Routine lease lost', details: { reason: 'ROUTINES_UNAVAILABLE' } } });
      return false;
    }
    const inserted = this.insertClaimedRun(attempt);
    if (inserted) { if (this.durable) this.active.set(attempt.routine.id, attempt.runId); return true; }
    this.discardUnstartedRun(attempt);
    if (this.durable && attempt.run.trigger === 'manual') throw new RoutineActiveError();
    return false;
  }

  /** The durable-slot claim or plain insert; discards the unstarted run and rethrows as a persistence failure on a write error. */
  private insertClaimedRun(attempt: RoutineRunAttempt): boolean {
    try {
      if (this.durable && attempt.scheduledSlotAt !== undefined) return this.claimDueSlotFor(attempt, attempt.scheduledSlotAt);
      return this.persistence.insertRun({ run: attempt.run }, this.durable ? { ...attempt.insertOptions, now: this.now() } : attempt.insertOptions) !== false;
    } catch (error) {
      this.discardUnstartedRun(attempt);
      throw this.asPersistenceFailure(attempt, error);
    }
  }

  private claimDueSlotFor(attempt: RoutineRunAttempt, scheduledSlotAt: number): boolean {
    const result = (this.persistence as RoutineDurablePersistence).claimDueSlot({
      routineId: attempt.routine.id, expectedNextRunAt: scheduledSlotAt,
      nextRunAt: nextRunAtForSchedule({ schedule: attempt.routine.schedule },
        { now: new Date(Math.max(this.now(), scheduledSlotAt + 1)) })?.getTime() ?? null,
      run: attempt.run, holderId: this.holderId!, now: this.now(),
    }, {});
    return result.claimed;
  }

  /**
   * Copies the real project/conversation/run IDs `prepare()` resolved back onto the start handle and
   * persists them. Scheduled fires always write (the row was inserted with routine placeholders);
   * manual fires write only when `prepare()` actually changed something.
   */
  private persistPreparedIds(attempt: RoutineRunAttempt): void {
    const { handlerStart, run } = attempt;
    const preparedIdsChanged =
      run.projectId !== handlerStart.projectId
      || run.conversationId !== handlerStart.conversationId
      || run.agentRunId !== handlerStart.agentRunId
      || run.assistantMessageId !== handlerStart.assistantMessageId;
    handlerStart.projectId = run.projectId!;
    handlerStart.conversationId = run.conversationId!;
    handlerStart.agentRunId = run.agentRunId!;
    if (this.durable) handlerStart.assistantMessageId = run.assistantMessageId ?? null;
    if (this.durable || attempt.scheduledSlotAt != null || preparedIdsChanged) {
      this.persistence.updateRun({ id: attempt.runId, patch: {
        projectId: handlerStart.projectId,
        conversationId: handlerStart.conversationId,
        agentRunId: handlerStart.agentRunId,
        ...(this.durable ? { assistantMessageId: run.assistantMessageId, agentId: run.agentId, model: run.model } : {}),
      } });
    }
  }

  /**
   * Finalizes a run whose `prepare()` step failed. Terminates the in-memory chat run created by
   * `handler(...)` so its `completion` promise resolves instead of waiting forever on a run that
   * will never start, surfacing (but not rethrowing) any cleanup failure, then persists the
   * terminal row.
   *
   * The placeholder IDs are cleared first: they are only replaced with real resources by
   * `prepare()`, so a failure before that enrichment would otherwise leave the terminal row
   * pointing at fabricated project/conversation IDs. For scheduled runs the slot claim was already
   * accepted at `insertRun()`, so retrying the same slot is not appropriate — the caller lets the
   * error propagate so the scheduler advances to the next cadence.
   */
  private finalizeUnpreparedRun(attempt: RoutineRunAttempt, error: unknown): void {
    const { run } = attempt;
    let discardError: unknown = null;
    try {
      attempt.handlerStart.discard?.();
    } catch (err) {
      discardError = err;
    }
    if (discardError != null) {
      this.reportFailure({ failure: discardError, step: 'Discard unprepared routine', message: `routine ${attempt.routine.id} prepare cleanup failed` });
    }
    run.projectId = clearRoutinePlaceholderId(run.projectId);
    run.conversationId = clearRoutinePlaceholderId(run.conversationId);
    run.agentRunId = clearRoutinePlaceholderId(run.agentRunId);
    this.persistence.updateRun({ id: attempt.runId, patch: {
      status: 'failed',
      completedAt: this.now(),
      summary: null,
      error: this.failureCopy({ failure: error, step: 'Prepare routine', message: 'Could not prepare the routine run. Check the routine and try again.' }),
      errorCode: null,
      projectId: run.projectId,
      conversationId: run.conversationId,
      agentRunId: run.agentRunId,
      ...(this.durable ? { assistantMessageId: run.assistantMessageId, agentId: run.agentId, model: run.model } : {}),
    } });
    this.releaseLegacySlot(attempt);
  }

  private failureCopy({ failure, step, message }: { failure: unknown; step: string; message: string }): string {
    return recordFailureCopy({ error: failure, step, operation: 'routine.run', message }, { reporter: this.reporter });
  }

  private reportFailure(required: Parameters<RoutineService['failureCopy']>[0]): void {
    const message = this.failureCopy(required);
    void orFallback({ work: () => this.report(message, describeErrorForLog({ err: required.failure })),
      step: 'Log routine run diagnostic', fallback: undefined });
  }

  /** Persists the terminal row once the host's run completes (or its completion promise rejects). */
  private wireRunCompletion(attempt: RoutineRunAttempt): void {
    attempt.handlerStart.completion
      .then((completion) => {
        this.persistence.updateRun({ id: attempt.runId, patch: {
          status: completion.status,
          ...(this.durable ? { agentRunId: attempt.handlerStart.agentRunId } : {}),
          completedAt: this.now(),
          summary: completion.summary ?? null,
          error: completion.error ?? null,
          errorCode: completion.errorCode ?? null,
        } });
        if (completion.status === 'succeeded' && attempt.run.trigger === 'scheduled') return this.disableFinishedOnce(attempt.routine);
        return undefined;
      })
      .catch((error) => {
        this.persistence.updateRun({ id: attempt.runId, patch: {
          status: 'failed',
          completedAt: this.now(),
          summary: null,
          error: this.failureCopy({ failure: error, step: 'Wait for routine completion', message: 'The routine run did not complete. Check the run history before trying again.' }),
          errorCode: null,
        } });
      })
      .then(() => { this.releaseLegacySlot(attempt); });
  }

  /**
   * Turns a `once` routine off after its scheduled run succeeded. A failed once run leaves the
   * routine enabled with no next run, so it shows as failed and does not fire again. A manual
   * "run now" before the instant is a trial and leaves the scheduled run in place. A routine edited
   * while its run was going fails the revision check, and the edit stands.
   */
  private disableFinishedOnce(routine: Routine): Promise<void> | undefined {
    if (routine.schedule.kind !== 'once' || !this.store) return undefined;
    const expectedRevision = (routine as Partial<Pick<DurableRoutine, 'revision'>>).revision;
    return this.store.setEnabled({ id: routine.id, enabled: false }, expectedRevision === undefined ? {} : { expectedRevision })
      .then(() => undefined, (failure: unknown) => {
        this.reportFailure({ failure, step: 'Disable finished once routine',
          message: `routine ${routine.id} ran once but could not be turned off; it will not run again` });
      });
  }

  /** Hands control to the host's `start()`, finalizing the row as failed if it throws synchronously. */
  private startPreparedRun(attempt: RoutineRunAttempt): void | Promise<void> {
    try {
      const launched = attempt.handlerStart.start?.();
      if (this.durable) return Promise.resolve(launched).then(() => {
        this.persistence.updateRun({ id: attempt.runId, patch: { agentRunId: attempt.handlerStart.agentRunId } });
      }, (error) => { this.finalizeUnpreparedRun(attempt, error); throw error; });
    } catch (error) {
      this.persistence.updateRun({ id: attempt.runId, patch: {
        status: 'failed',
        completedAt: this.now(),
        summary: null,
        error: this.failureCopy({ failure: error, step: 'Start routine', message: 'Could not start the routine run. Check the routine and try again.' }),
        errorCode: null,
      } });
      this.releaseLegacySlot(attempt);
      throw error;
    }
  }

  private async fireSlot(routine: Routine, trigger: RoutineRunTrigger, startedAt: number, runId: string,
    options: { scheduledSlotAt?: number; catchUp?: boolean; current?: () => boolean }): Promise<RoutineRunHandlerStart> {
    const handler = this.runHandler;
    if (!handler) throw new Error('Routine run handler is not configured');
    // Admission precedes even handle creation, which may itself perform external work.
    if (routine.createdByKind === 'agent') await this.admitRoutine({});
    const handlerStart = await handler({ routine, trigger, startedAt, runId,
      ...(this.durable ? scheduledHandlerInput({ options }) : {}),
    });
    const attempt = claimStrategy({ routine, trigger, startedAt, runId, handlerStart, options }, this.durable ? { holderId: this.holderId! } : {});
    const { run } = attempt;
    if (!this.claimRunRow(attempt)) {
      this.releaseLegacySlot(attempt);
      return handlerStart;
    }
    // `await` stays inline here rather than moving into a helper: wrapping it in an extra async
    // frame would add microtask ticks that callers observe.
    try {
      await handlerStart.prepare?.(run);
      this.persistPreparedIds(attempt);
    } catch (error) {
      this.finalizeUnpreparedRun(attempt, error);
      throw error;
    }
    this.wireRunCompletion(attempt);
    const launched = this.startPreparedRun(attempt);
    if (this.durable) await launched;
    return handlerStart;
  }

  /** Missing/unavailable gates fail closed for agent provenance; no native diagnostic escapes. */
  private async admitRoutine(_required: Record<string, never>, _optional = {}): Promise<void> {
    try {
      if (await this.agentPauseGate?.agentWorkAllowed({}, {})) return;
    } catch { /* A gate outage must not release held work. */ }
    throw new RoutinePausedError({});
  }

  private async start_(
    routineId: string,
    trigger: RoutineRunTrigger,
    options: { scheduledSlotAt?: number; catchUp?: boolean; current?: () => boolean } = {},
  ): Promise<RoutineRunHandlerStart> {
    const inflight = this.inflight.get(routineId);
    if (inflight && !this.durable) return inflight;

    const routine = this.persistence.list().find((r) => r.id === routineId);
    if (!routine) throw new Error(`Routine ${routineId} not found`);
    // Keep the legacy preflight and dispatch checks separate so removing a handler during admission cannot start work.
    if (!routine.job && !this.runHandler) throw new Error('Routine run handler is not configured');

    this.checkAdmissionCapacity(routine, trigger);
    const startedAt = this.now();
    const runId = `routine-run-${this.newId()}`;
    const input = { routine, trigger, startedAt, runId, options };
    const promise = routine.job ? this.runGeneric(input) : this.launchLegacy(input);
    this.inflight.set(routineId, promise);
    // The trailing `finally(...)` returns a new promise that mirrors the original rejection;
    // without `.catch` it would surface as an unhandled rejection (fatal in modern Node) when the
    // handler rejects before producing a start handle. The original `promise` is still returned
    // to callers, who handle the rejection there.
    promise
      .finally(() => {
        if (this.inflight.get(routineId) === promise) this.inflight.delete(routineId);
      })
      .catch(() => {});
    return promise;
  }

  private checkAdmissionCapacity(routine: Routine, trigger: RoutineRunTrigger): void {
    // Hosts that persist approval proposals can display them without dispatching them.
    if (routine.approvalPending) throw new RoutinePausedError({});
    const kind = routineJobKind(routine);
    const generic = this.jobs.activeRunIds().length;
    const legacy = this.legacySlots.size;
    const byKind = kind === 'agent-prompt' ? legacy : this.jobs.activeKindCount(kind);
    const cap = this.concurrency.byKind[kind];
    // A scheduled slot stays due while capacity is exhausted.
    if (generic + legacy < this.concurrency.total && (cap === undefined || byKind < cap)) return;
    if (trigger === 'scheduled') throw new RoutineSlotPendingError(1_000, 'ROUTINE_CAPACITY_REACHED', 'all routine run slots for this job are in use');
    throw new RoutineActiveError();
  }

  private launchLegacy({ routine, trigger, startedAt, runId, options }: GenericRunInput): Promise<RoutineRunHandlerStart> {
    // Reserve capacity before awaiting a legacy handler that may be preparing a run handle.
    this.legacySlots.add(runId);
    const started = this.fireSlot(routine, trigger, startedAt, runId, options);
    void started.catch(() => { this.legacySlots.delete(runId); });
    return started;
  }

  private releaseLegacySlot({ routine, runId }: RoutineRunAttempt): void {
    this.legacySlots.delete(runId);
    if (this.active.get(routine.id) === runId) this.active.delete(routine.id);
  }

  private runGeneric(input: GenericRunInput): Promise<RoutineRunHandlerStart> {
    return this.jobs.run(input, {
      holderId: this.holderId,
      claim: (attempt) => this.insertClaimedRun(attempt),
      wouldOwn: () => this.leaseState() === 'owner',
    });
  }

}

function scheduledHandlerInput({ options }: { options: { catchUp?: boolean; scheduledSlotAt?: number } }, _optional = {}): { catchUp: boolean; slotAt: number | null } {
  return { catchUp: options.catchUp ?? false, slotAt: options.scheduledSlotAt ?? null };
}
