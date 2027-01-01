import { errorMessageOf } from '@jini-ai/core/primitives';
import type { ToolSpendApproval } from '@jini-ai/core';
import type { SchedulerPort } from '../scheduler.js';
import { claimStrategy, type RoutineRunAttempt } from './durable-scheduler.js';
import { publicRoutineRefs, type RoutineDelivery } from './delivery.js';
import { readRunMatches } from './reported-matches.js';
import { RoutineExecution } from './execution.js';
import { effectiveRoutineLimits, missingRoutineHandler, RoutineJobError, routineJobKind } from './handlers.js';
import type { RoutineHandlerSet, RoutineJobContext, RoutineJobHandler, RoutineJobOutcome } from './handlers.js';
import { RoutineActiveError, RoutineSlotPendingError } from './routine-errors.js';
import { hasVaryingContentGrant, routineActionGate, type RoutineToolContentPolicies } from './action-gate.js';
import { createMemoryRoutineSpendLedger, createRoutineSpendGate } from './spending.js';
import type { Routine, RoutinePersistence, RoutineRun, RoutineRunCompletion, RoutineRunHandlerStart, RoutineRunTrigger } from './types.js';

export interface GenericRunInput {
  routine: Routine;
  trigger: RoutineRunTrigger;
  startedAt: number;
  runId: string;
  options: { scheduledSlotAt?: number; catchUp?: boolean; current?: () => boolean };
}

interface ActiveJob {
  kind: string;
  runId: string;
  execution: RoutineExecution;
  claimed: boolean;
}

interface RunAdmission {
  holderId?: string | undefined;
  claim(attempt: RoutineRunAttempt): boolean;
  wouldOwn(): boolean;
}

interface RunnerInput {
  registry: RoutineHandlerSet;
  persistence: RoutinePersistence;
  delivery: RoutineDelivery;
  now: () => number;
  timers: SchedulerPort;
  approveSpend?: ToolSpendApproval | undefined;
  contentPolicies?: RoutineToolContentPolicies | undefined;
  disableOnce(routine: Routine): void | Promise<void>;
}

function failureOutcome(error: unknown): RoutineJobOutcome {
  if (error instanceof RoutineJobError) {
    // RoutineJobError text is written for the run history.
    // The run history carries the authored job refusal.
    return { status: 'failed', error: errorMessageOf({ error }), errorCode: error.code };
  }
  // Custom handlers return an outcome for user-facing domain failures.
  return { status: 'failed', error: 'ROUTINE_JOB_FAILED: the routine handler failed; check the run history and try again', errorCode: 'ROUTINE_JOB_FAILED' };
}

function isNotification(outcome: RoutineRunCompletion | RoutineJobOutcome): outcome is RoutineJobOutcome & Required<Pick<RoutineJobOutcome, 'notify'>> {
  return 'notify' in outcome && outcome.notify !== undefined;
}

export class GenericRoutineRunner {
  private readonly active = new Map<string, ActiveJob>();
  private readonly memoryLedger = createMemoryRoutineSpendLedger();

  constructor(private readonly input: RunnerInput) {}

  get registry() { return this.input.registry; }

  legacyRunGrants(routine: Routine, trigger: RoutineRunTrigger, runId: string) {
    if (trigger !== 'scheduled' || !hasVaryingContentGrant(routine.grants)) return {};
    // Legacy handlers forward these gates on their RunRef. The executor supplies the payment
    // invocation's cancellation signal. There is no separate scheduler execution for this path.
    return {
      ...routineActionGate(routine.grants, trigger, this.input.contentPolicies ?? {}),
      spendGate: createRoutineSpendGate({
        routine, runId, signal: new AbortController().signal, now: this.input.now,
        ledger: this.spendLedger(), requireCappedApproval: true,
        onLimit: () => {}, entry: line => this.entry(runId, line),
      }, { approve: this.input.approveSpend }),
    };
  }

  private spendLedger() {
    const { persistence } = this.input;
    return persistence.spendLedger ?? ('claimDueSlot' in persistence ? undefined : this.memoryLedger);
  }

  leadMs(routine: Routine): number {
    return Math.max(0, this.registry.get(routineJobKind(routine))?.leadMs ?? 0);
  }

  activeRunIds(): string[] { return [...this.active.values()].map(job => job.runId); }

  activeKindCount(kind: string): number {
    return [...this.active.values()].filter(job => job.kind === kind).length;
  }

  cancel(routineId: string, runId: string): boolean {
    const job = this.active.get(routineId);
    if (job?.runId !== runId) return false;
    job.execution.cancel();
    return true;
  }

  invalidatePreparation(routineId?: string): void {
    for (const [id, job] of this.active) {
      // Edits and quiescing prevent dispatch of an old snapshot while already started work can settle.
      if (!job.claimed && (routineId === undefined || id === routineId)) job.execution.cancel();
    }
  }

  cancelAll(source: 'lease_lost' | 'shutdown' = 'shutdown'): void {
    for (const job of this.active.values()) job.execution.cancel(source);
  }

  async run(input: GenericRunInput, admission: RunAdmission): Promise<RoutineRunHandlerStart> {
    const kind = routineJobKind(input.routine);
    const handler = this.registry.get(kind);
    if (!handler) return this.holdMissing(input, admission, kind);
    if (this.active.has(input.routine.id)) {
      // The due slot remains pending until the previous run has a terminal record.
      if (input.trigger === 'scheduled') throw new RoutineSlotPendingError(1_000, 'ROUTINE_RUN_ACTIVE', 'this routine still has an active run');
      throw new RoutineActiveError();
    }
    const execution = new RoutineExecution(effectiveRoutineLimits(handler, input.routine.limits), this.input.timers);
    this.active.set(input.routine.id, { kind, runId: input.runId, execution, claimed: false });
    try {
      return await this.prepareAndClaim(input, admission, handler, execution);
    } catch (error) {
      this.active.delete(input.routine.id);
      throw error;
    }
  }

  private holdMissing(input: GenericRunInput, admission: RunAdmission, kind: string): never {
    const error = missingRoutineHandler(kind);
    const latest = this.input.persistence.getLatestRun({ routineId: input.routine.id });
    // Record a diagnostic without claiming the occurrence. Reinstalling the kind can still claim it.
    if (latest?.errorCode !== error.code || latest.refs?.missingSlot !== String(input.options.scheduledSlotAt)) {
      const outcome = failureOutcome(error);
      const attempt = claimStrategy({
        ...input, options: {}, handlerStart: this.handle(input.runId, Promise.resolve(outcome)),
      }, { holderId: admission.holderId });
      this.clearLegacyIds(attempt.run);
      Object.assign(attempt.run, {
        // The run history explains why its scheduled slot could not be claimed.
        status: 'failed', completedAt: this.input.now(), error: errorMessageOf({ error }), errorCode: error.code,
        refs: { missingSlot: String(input.options.scheduledSlotAt) },
      });
      if (input.options.current?.() !== false) admission.claim(attempt);
    }
    if (input.trigger === 'manual') throw error;
    throw new RoutineSlotPendingError(30_000, error.code, error.message.slice(error.code.length + 2));
  }

  private async prepareAndClaim(input: GenericRunInput, admission: RunAdmission, handler: RoutineJobHandler, execution: RoutineExecution) {
    const entries: { level: string; text: string }[] = [];
    const context = this.context(input, execution, line => entries.push(line));
    const prepared = await this.prepare(handler, context);
    await this.waitForSlot(input.options.scheduledSlotAt, execution.signal);
    const handle = this.handle(input.runId, Promise.resolve(execution.cancellation ?? prepared ?? { status: 'canceled' }));
    const attempt = claimStrategy({ ...input, startedAt: this.input.now(), handlerStart: handle }, { holderId: admission.holderId });
    this.clearLegacyIds(attempt.run);
    // Preparation may outlive an edit or lease takeover. Only the current owner can start.
    if (execution.signal.aborted || input.options.current?.() === false || !admission.claim(attempt)) {
      this.active.delete(input.routine.id);
      return handle;
    }
    this.active.get(input.routine.id)!.claimed = true;
    context.entry = (line) => this.entry(input.runId, line);
    for (const line of entries) context.entry(line);
    const completion = prepared ? Promise.resolve(prepared) : this.launch(handler, context, execution, attempt.run);
    handle.completion = execution.wait(completion).then(
      outcome => this.finish(input, admission, attempt.run, execution, outcome),
      error => this.finish(input, admission, attempt.run, execution, failureOutcome(error)),
    ).finally(() => { this.active.delete(input.routine.id); });
    // Scheduled handles are intentionally detached but failures still reach manual callers.
    void handle.completion.catch(() => {});
    return handle;
  }

  private async prepare(handler: RoutineJobHandler, context: RoutineJobContext): Promise<RoutineJobOutcome | undefined> {
    if (!handler.prepare) return undefined;
    try {
      await untilAborted(Promise.resolve(handler.prepare(context)), context.signal);
      return undefined;
    } catch (error) { return failureOutcome(error); }
  }

  private clearLegacyIds(run: RoutineRun): void {
    delete run.projectId;
    delete run.conversationId;
    delete run.agentRunId;
  }

  private handle(runId: string, completion: Promise<RoutineRunCompletion>): RoutineRunHandlerStart {
    return { runId, projectId: '', conversationId: '', agentRunId: '', completion };
  }

  private context(input: GenericRunInput, execution: RoutineExecution, entry: RoutineJobContext['entry']): RoutineJobContext {
    const { routine, runId, trigger, options } = input;
    const { signal } = execution;
    const spendGate = createRoutineSpendGate({
      routine, runId, signal, now: this.input.now,
      ledger: this.spendLedger(), requireCappedApproval: hasVaryingContentGrant(routine.grants),
      onLimit: (error) => execution.markSpendLimit(error),
      onSettled: (amount, currency) => execution.recordSpend(amount, currency),
      onApprovalWait: (waiting) => {
        execution.setApprovalWaiting(waiting);
        if (waiting) this.entry(runId, { level: 'info', text: 'Waiting for your approval to make a payment' });
      },
      entry: line => this.entry(runId, line),
    }, { approve: this.input.approveSpend });
    return {
      routine, input: routine.job?.input, runId, trigger, catchUp: options.catchUp ?? false,
      slotAt: options.scheduledSlotAt ?? null, signal, scheduled: true, grants: routine.grants ?? null,
      record: usage => execution.record(usage), entry,
      spendGate, ...routineActionGate(routine.grants, trigger, this.input.contentPolicies ?? {}),
    };
  }

  private entry(runId: string, line: { level: string; text: string }): void {
    this.input.persistence.appendRunEntry?.({ runId, ...line, createdAt: this.input.now() });
  }

  private waitForSlot(slotAt: number | undefined, signal: AbortSignal): Promise<void> {
    const delay = (slotAt ?? 0) - this.input.now();
    if (delay <= 0 || signal.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => { cancel(); signal.removeEventListener('abort', finish); resolve(); };
      const cancel = this.input.timers.schedule({ delayMs: delay, callback: finish });
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  private launch(handler: RoutineJobHandler, context: RoutineJobContext, execution: RoutineExecution, run: RoutineRun): Promise<RoutineJobOutcome> {
    execution.begin();
    try {
      const started = handler.start(context);
      // The delivery checkpoint key belongs to the scheduler, not to job-provided references.
      const refs = publicRoutineRefs(started.refs);
      if (refs) run.refs = refs;
      return started.completion;
    } catch (error) { return Promise.resolve(failureOutcome(error)); }
  }

  private async finish(input: GenericRunInput, admission: RunAdmission, run: RoutineRun, execution: RoutineExecution,
    outcome: RoutineRunCompletion | RoutineJobOutcome): Promise<RoutineRunCompletion> {
    // A replaced durable owner reconciles its predecessor's running records.
    if (!admission.wouldOwn() && admission.holderId) return outcome;
    const { result, matches, notify } = this.deliveryOutcome(input.routine, outcome);
    const usage = execution.usage();
    this.noteCost(input, usage.costMicros);
    const patch = { ...this.settlement(run, result), ...usage };
    if (notify) this.input.delivery.enqueue(patch, input.routine, result, notify, { matches });
    else {
      this.input.persistence.updateRun({ id: input.runId, patch });
      if (result.status === 'succeeded' && input.trigger === 'scheduled') await this.input.disableOnce(input.routine);
    }
    return result;
  }

  private deliveryOutcome(routine: Routine, outcome: RoutineRunCompletion | RoutineJobOutcome) {
    const notify = isNotification(outcome) ? outcome.notify : undefined;
    // Existing hosts and failure notices keep the job handler's normal delivery behavior.
    if (routine.delivery?.notify !== 'new-match' || outcome.status !== 'succeeded') return { result: outcome, notify };
    try {
      const matches = readRunMatches(outcome);
      // Empty results still complete successfully and need no delivery checkpoint.
      if (!matches.length) return { result: outcome };
      this.input.delivery.assertMatchStorage();
      return { result: outcome, matches, notify: { text: notify?.text ?? outcome.summary ?? 'New matches found' } };
    } catch (error) {
      return { result: failureOutcome(new RoutineJobError('ROUTINE_MATCHES_INVALID', errorMessageOf({ error }))) };
    }
  }

  private settlement(run: RoutineRun, outcome: RoutineRunCompletion): RoutineRun {
    const stored = this.input.persistence.getRun?.({ id: run.id });
    return {
      ...run, ...(stored?.sequence === undefined ? {} : { sequence: stored.sequence }), status: outcome.status, completedAt: this.input.now(),
      summary: outcome.summary ?? null, error: outcome.error ?? null, errorCode: outcome.errorCode ?? null,
    };
  }

  private noteCost(input: GenericRunInput, costMicros?: number): void {
    if (costMicros !== undefined || routineJobKind(input.routine) !== 'agent-run') return;
    const handler = this.registry.get('agent-run');
    const engine = handler?.capabilities?.(input.routine.job?.input).engine ?? input.routine.model ?? 'unknown';
    this.entry(input.runId, { level: 'warn', text: `cost not reported by engine ${engine}` });
  }
}

function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const abort = () => resolve(undefined);
    signal.addEventListener('abort', abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort)).catch(() => {});
  });
}
