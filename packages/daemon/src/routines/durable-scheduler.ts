import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { describeErrorForLog } from '@jini-ai/core';
import { observed, orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { SchedulerPort } from '../scheduler.js';
import { nextRunAtForSchedule } from './schedule.js';
import { describeSkippedSlots, missedSlotWindow } from './missed-slots.js';
import { RoutinePausedError, RoutineSlotPendingError, ScheduledRunPersistenceError } from './routine-errors.js';
import type { ReconcileReason, Routine, RoutineDurablePersistence, RoutineRun, RoutineRunHandlerStart, RoutineRunTrigger } from './types.js';

/** `skip` re-seeds a slot missed before an assistant enable; `record-skip` is a `missedRun: 'skip'` routine's skipped run. */
type SlotDecision = 'seed' | 'future' | 'ordinary' | 'catch-up' | 'skip' | 'record-skip';

export class DurableScheduler {
  private state: 'owner' | 'passive' | 'stopped' = 'stopped';
  private accepting = false;
  private generation = 0;
  private generations = new Map<string, number>();
  private armed = new Map<string, { cancel: () => void; slotAt: number }>();
  private heartbeat: (() => void) | undefined;
  private retry: (() => void) | undefined;
  private drains = new Set<() => void>();
  private ready: Promise<void> = Promise.resolve();
  private pendingReady: { resolve: () => void; reject: (error: unknown) => void } | undefined;
  private reason: ReconcileReason = 'start';
  /** Wall-clock expiry of the lease this process last wrote; past it, the row may already be someone else's. */
  private leaseExpiresAt = 0;
  /** The last wall/monotonic pair a passive acquire attempt saw (see {@link DurableScheduler.sleptSinceLastLook}). */
  private lastLook: { wall: number; mono: number } | undefined;

  constructor(private readonly input: {
    persistence: RoutineDurablePersistence; holderId: string; holderVersion?: number | undefined; now: () => number; monotonicNow: () => number; timers: SchedulerPort;
    newId: () => string;
    graceMs: number; maxArmMs: number; leaseTtlMs: number;
    policy: { activeSlotVisibility: 'diagnostic-only'; catchUpOnAssistantEnable: boolean };
    log: (code: string, detail: unknown) => void;
    reporter?: Pick<ErrorReporter, 'record'> | undefined;
    onInterrupted: (required: { runs: RoutineRun[] }, optional: Record<string, never>) => Promise<void>;
    fireSlot: (routineId: string, options: { scheduledSlotAt: number; catchUp: boolean; current: () => boolean }) => Promise<unknown>;
    pendingRunIds: () => string[];
    /** Called for each enabled routine the scheduler is about to place. */
    onRoutineScheduled: (routine: Routine) => void;
    leadMs?: (routine: Routine) => number;
    onLeaseLost?: () => void;
  }) {}

  start(_required = {}, { reason = 'start' }: { reason?: ReconcileReason } = {}): void {
    if (this.state !== 'stopped' && this.accepting) return;
    this.reason = reason;
    this.accepting = true;
    this.ready = new Promise((resolve, reject) => { this.pendingReady = { resolve, reject }; });
    observed({ promise: this.ready });
    if (this.state === 'owner') {
      this.startWork({ work: () => this.reconcileSlots(reason) });
      return;
    }
    this.acquireLease();
  }

  private reportFailure({ error, step }: { error: unknown; step: string }, { code = 'ROUTINES_SCHEDULER_FAILED' } = {}): void {
    recordFailureReference({ error, step, operation: 'routine.schedule' }, { reporter: this.input.reporter });
    this.log({ code, detail: describeErrorForLog({ err: error }) });
  }

  private log({ code, detail }: { code: string; detail: unknown }, _optional = {}): void {
    void orFallback({ work: () => this.input.log(code, detail), fallback: undefined, step: 'Log routine scheduler diagnostic' });
  }

  private detach({ work, step }: { work: () => void | Promise<void>; step: string }, _optional = {}): void {
    void orFallback({ work, step, fallback: undefined }, { observe: failure => this.reportFailure(failure) });
  }

  private startWork({ work }: { work: () => void | Promise<void> }, _optional = {}): void {
    const generation = this.generation;
    const ready = this.pendingReady;
    const step = 'Reconcile routine startup';
    void orFallback({ work: async () => {
      await work();
      if (ready !== this.pendingReady || generation !== this.generation || this.state !== 'owner') return;
      this.pendingReady = undefined;
      ready?.resolve();
    }, step, fallback: undefined }, { observe: failure => {
      if (generation !== this.generation) return;
      if (ready && ready === this.pendingReady) {
        this.pendingReady = undefined;
        this.detach({ work: () => this.stop(), step: 'Stop failed routine startup' });
        ready.reject(failure.error);
      } else {
        this.loseLease();
      }
      this.reportFailure(failure);
    } });
  }

  whenReady(_required = {}, _optional = {}): Promise<void> { return this.ready; }
  leaseState(_required = {}, _optional = {}): 'owner' | 'passive' | 'stopped' { return this.state; }

  claimStrategy(_required = {}, _optional = {}): () => boolean {
    if (!this.accepting || this.state !== 'owner') throw new ClientFacingError({ apiError:
      { code: 'SERVICE_UNAVAILABLE', message: 'Routine lease lost', details: { reason: 'ROUTINES_UNAVAILABLE' } } });
    const generation = this.generation;
    return () => this.accepting && this.state === 'owner' && generation === this.generation;
  }

  private acquireLease(): void {
    const generation = this.generation;
    this.startWork({ work: async () => {
      if (!this.tryAcquireLease()) {
        if (!this.pendingReady) this.schedulePassiveAcquisition();
        else this.goPassive();
        return;
      }
      this.state = 'owner';
      this.lastLook = undefined;
      this.renewLease();
      await this.reconcileInFlight();
      if (generation === this.generation && this.state === 'owner') await this.reconcileSlots(this.reason);
    } });
  }

  private tryAcquireLease(): boolean {
    // Sleep-safe takeover: when the whole machine slept past the TTL, every holder's lease looks
    // expired on wake, and whichever process's timer fires first could take over and interrupt a run
    // whose owner is alive and about to renew. A wall-vs-monotonic gap proves this process slept, so
    // it waits one more TTL of awake time; a live owner renews within TTL/3, a dead one does not.
    const work = (): boolean => !this.sleptSinceLastLook() && this.writeLease();
    // The initial caller observes a startup failure. An already-running scheduler stays passive
    // and can use its regular acquisition timer after a transient storage fault.
    if (this.pendingReady) return work();
    return orFallbackSync({ work, step: 'Acquire routine lease', fallback: false },
      { observe: failure => this.reportFailure(failure) });
  }

  private writeLease(): boolean {
    const { persistence, holderId, now, leaseTtlMs } = this.input;
    const acquiredAt = now();
    const version = this.input.holderVersion;
    const acquired = persistence.acquireLease({ holderId, now: acquiredAt, ttlMs: leaseTtlMs, ...(version === undefined ? {} : { holderVersion: version }) }, {});
    if (acquired) this.leaseExpiresAt = acquiredAt + leaseTtlMs;
    return acquired;
  }

  /** True when wall time ran ahead of monotonic time since the last look by more than TTL/3 (a suspend). */
  private sleptSinceLastLook(): boolean {
    const look = { wall: this.input.now(), mono: this.input.monotonicNow() };
    const last = this.lastLook;
    this.lastLook = look;
    if (!last) return false;
    return (look.wall - last.wall) - (look.mono - last.mono) > this.input.leaseTtlMs / 3;
  }

  private goPassive(): void {
    this.state = 'passive';
    if (!this.accepting) return;
    if (this.lastLook === undefined) this.lastLook = { wall: this.input.now(), mono: this.input.monotonicNow() };
    const generation = this.generation;
    this.retry = this.input.timers.schedule({ delayMs: this.input.leaseTtlMs, callback: () => {
      if (generation === this.generation && this.state === 'passive' && this.accepting) this.acquireLease();
    } });
  }

  /** Fences every claim path the moment a renewal fails: no timer of this generation may fire again.
   * Invalidate ownership before teardown or diagnostics, since either can call back into the scheduler. */
  private loseLease(): void {
    this.state = 'passive';
    this.generation += 1;
    this.cancelArmed();
    this.input.onLeaseLost?.();
    this.cancelHeartbeat();
    this.log({ code: 'ROUTINES_LEASE_LOST', detail: { holderId: this.input.holderId } });
    this.schedulePassiveAcquisition();
  }

  private schedulePassiveAcquisition(): void {
    const rearmed = orFallbackSync({ work: () => { this.goPassive(); return true; }, step: 'Schedule routine lease acquisition', fallback: false },
      { observe: failure => this.reportFailure(failure) });
    if (!rearmed) this.quiesce();
  }

  private cancelHeartbeat(): void {
    const cancel = this.heartbeat;
    this.heartbeat = undefined;
    this.cancelTimer(cancel);
  }

  private cancelTimer(cancel: (() => void) | undefined): void {
    this.detach({ work: () => cancel?.(), step: 'Cancel routine timer' });
  }

  private cancelArmed(): void {
    for (const entry of this.armed.values()) this.cancelTimer(entry.cancel);
    this.armed.clear();
  }

  /** Confirm ownership before claiming after a suspend or renewing the heartbeat. */
  private refreshLease(): boolean {
    const renewed = orFallbackSync({ work: () => this.writeLease(), step: 'Renew routine lease', fallback: false }, {
      observe: failure => {
        this.loseLease();
        this.reportFailure(failure);
      },
    });
    if (!renewed && this.state === 'owner') this.loseLease();
    return renewed;
  }

  /**
   * Fenced renew-on-wake. Timers run on monotonic time, so after a suspend the wall clock may be past
   * the lease this process wrote; renew (holder-checked in the store) before acting on any slot, and
   * fence if another holder has legitimately taken over meanwhile.
   */
  private ensureLease(): boolean {
    return this.state === 'owner' && (this.input.now() < this.leaseExpiresAt || this.refreshLease());
  }

  private beginUpgradeDrain(): void {
    if (!this.accepting || !this.input.persistence.hasUpgradeRequest?.({ holderId: this.input.holderId, now: this.input.now() })) return;
    // Stop admitting new work, but keep the lease renewed while existing work settles.
    this.quiesce();
    this.detach({
      step: 'Drain routines for an upgraded app',
      work: async () => {
        const { drained } = await this.drainActive();
        if (!drained) this.input.onLeaseLost?.();
        this.stop();
      },
    });
  }

  private renewLease(): void {
    const { timers, leaseTtlMs } = this.input;
    const cancel = timers.schedule({ delayMs: leaseTtlMs / 3, callback: () => {
      // A queued heartbeat may outlive its cancellation and the next lease acquisition.
      if (this.heartbeat !== cancel || this.state !== 'owner' || !this.refreshLease()) return;
      orFallbackSync({ work: () => { this.beginUpgradeDrain(); this.renewLease(); }, step: 'Schedule routine lease renewal', fallback: undefined }, {
        observe: failure => {
          this.loseLease();
          this.reportFailure(failure);
        },
      });
    } });
    this.heartbeat = cancel;
  }

  private async reconcileInFlight(): Promise<void> {
    const { persistence, holderId, now, onInterrupted } = this.input;
    const runs = persistence.listInFlight({}, {});
    persistence.markInterrupted({ runIds: runs.map((r) => r.id), now: now(), holderId }, {});
    try { await onInterrupted({ runs }, {}); }
    catch (error) {
      this.reportFailure({ error, step: 'Notify interrupted routine runs' }, { code: 'ROUTINES_INTERRUPT_HOOK_FAILED' });
    }
  }

  async reconcile({ reason }: { reason: ReconcileReason }, _optional = {}): Promise<void> {
    try {
      await this.reconcileSlots(reason);
    } catch (error) {
      this.reportFailure({ error, step: 'Reconcile routine schedule' });
      throw error;
    }
  }

  private async reconcileSlots(reason: ReconcileReason): Promise<void> {
    if (this.state !== 'owner' || !this.accepting || !this.ensureLease()) return;
    const routines = this.input.persistence.list();
    for (const id of this.armed.keys()) {
      if (!routines.some((r) => r.id === id)) this.unschedule({ routineId: id });
    }
    await Promise.all(routines.map((routine) => this.applySlotDecision(routine, reason)));
  }

  rescheduleOne({ routineId }: { routineId: string }, _optional = {}): void {
    this.detach({ step: 'Reschedule routine', work: () => {
      this.unschedule({ routineId });
      if (!this.accepting || !this.ensureLease()) return;
      const routine = this.input.persistence.list().find((r) => r.id === routineId);
      if (routine) return this.applySlotDecision(routine, 'edit');
    } });
  }

  unschedule({ routineId }: { routineId: string }): void {
    this.generations.set(routineId, (this.generations.get(routineId) ?? 0) + 1);
    const entry = this.armed.get(routineId);
    this.armed.delete(routineId);
    this.cancelTimer(entry?.cancel);
  }

  private classifySlot(routine: Routine, reason: ReconcileReason): SlotDecision {
    if (routine.nextRunAt === null) return 'seed';
    const lateness = this.input.now() - routine.nextRunAt;
    if (lateness < 0) return 'future';
    if (lateness <= this.input.graceMs) return 'ordinary';
    return this.classifyMissedSlot(routine, reason);
  }

  /** A slot past the grace period. */
  private classifyMissedSlot(routine: Routine, reason: ReconcileReason): SlotDecision {
    // The routine's own setting comes first. A skip starts no agent work, so it needs no admission;
    // an assistant hold still applies to the next slot, which runs through the gate as usual.
    if (routine.missedRun === 'skip') return 'record-skip';
    // A durable assistant hold must survive re-enabling; only the host gate may release it.
    if (routine.createdByKind === 'agent') return 'catch-up';
    if (reason === 'enable' && !this.input.policy.catchUpOnAssistantEnable) return 'skip';
    return 'catch-up';
  }

  private async applySlotDecision(routine: Routine, reason: ReconcileReason): Promise<void> {
    if (!routine.enabled) { this.unschedule({ routineId: routine.id }); return; }
    this.input.onRoutineScheduled(routine);
    const decision = this.classifySlot(routine, reason);
    if (decision === 'seed' || decision === 'skip') {
      const { persistence, holderId, now } = this.input;
      const nextRunAt = nextRunAtForSchedule({ schedule: routine.schedule }, { now: new Date(now()) })?.getTime() ?? null;
      if (!persistence.setNextRunAt({ routineId: routine.id, expected: routine.nextRunAt, nextRunAt, holderId, now: now() }, {})) {
        this.rearmFromStore(routine.id); return;
      }
      if (nextRunAt !== null) this.arm(routine, nextRunAt);
      return;
    }
    if (decision === 'future') { this.armOrPrepare(routine); return; }
    if (decision === 'record-skip') { this.recordMissedSlots(routine, routine.nextRunAt!); return; }
    this.unschedule({ routineId: routine.id });
    await this.fireSlot(routine.id, routine.nextRunAt!, decision === 'catch-up', 0);
  }

  /**
   * One `skipped` run for every slot missed since `firstSlotAt`, then the next future slot. A once
   * routine has no next slot, so the same write turns it off.
   */
  private recordMissedSlots(routine: Routine, firstSlotAt: number): void {
    const { persistence, holderId, now, newId } = this.input;
    const time = now();
    const window = missedSlotWindow({ schedule: routine.schedule, firstSlotAt, now: time });
    const nextRunAt = nextRunAtForSchedule({ schedule: routine.schedule }, { now: new Date(time) })?.getTime() ?? null;
    const run: RoutineRun = { id: newId(), routineId: routine.id, trigger: 'scheduled', status: 'skipped',
      // Preserve the original identifiers in legacy history while generic records need none.
      ...(routine.job ? {} : { projectId: '', conversationId: '', agentRunId: '' }),
      startedAt: time, completedAt: time,
      summary: describeSkippedSlots(window), error: null, errorCode: null, catchUp: false, holderId,
      slotAt: window.firstSlotAt, lastSlotAt: window.lastSlotAt, missedCount: window.missedCount,
      approvalState: 'none', approvalRef: null, approvalSince: null, assistantMessageId: null,
      agentId: routine.agentId, model: routine.model ?? null };
    if (!persistence.recordSkipped({ routineId: routine.id, expected: firstSlotAt, nextRunAt, run, holderId, now: time }, {})) {
      this.rearmFromStore(routine.id); return;
    }
    if (nextRunAt === null) this.unschedule({ routineId: routine.id });
    else this.arm(routine, nextRunAt);
  }

  /** Capture both generations now; a later owner or routine edit invalidates the callback. */
  private captureSlotOwnership({ routineId }: { routineId: string }): () => boolean {
    const generation = this.generation;
    const localGeneration = this.generations.get(routineId);
    return () => this.accepting && this.state === 'owner' && this.generation === generation
      && this.generations.get(routineId) === localGeneration;
  }

  private armOrPrepare(routine: Routine): void {
    const slot = routine.nextRunAt!;
    const lead = this.input.leadMs?.(routine) ?? 0;
    // Preparation can run early, while the atomic slot claim still waits until its due time.
    if (lead > 0 && slot - this.input.now() <= lead) {
      this.detach({ work: () => this.fireSlot(routine.id, slot, false, 0), step: 'Prepare scheduled routine' });
    } else this.arm(routine, slot);
  }

  private arm(routine: Routine, slotAt: number): void {
    const routineId = routine.id;
    this.unschedule({ routineId });
    const current = this.captureSlotOwnership({ routineId });
    const lead = this.input.leadMs?.(routine) ?? 0;
    const beforeSlot = slotAt - lead - this.input.now();
    const delayMs = Math.max(lead ? 1 : 1000, Math.min(this.input.maxArmMs, beforeSlot));
    const cancel = this.input.timers.schedule({ delayMs, callback: () => {
      if (!current()) return;
      this.armed.delete(routineId);
      this.detach({ work: () => this.onTimer(routineId), step: 'Wake scheduled routine' });
    } });
    this.armed.set(routineId, { cancel, slotAt });
  }

  private async onTimer(routineId: string): Promise<void> {
    if (!this.ensureLease()) return;
    const routine = this.input.persistence.list().find((r) => r.id === routineId);
    if (!routine) { this.unschedule({ routineId }); return; }
    await this.applySlotDecision(routine, 'wake');
  }

  private async fireSlot(routineId: string, slotAt: number, catchUp: boolean, retry: number): Promise<void> {
    const current = this.captureSlotOwnership({ routineId });
    if (!current()) return;
    try {
      await this.input.fireSlot(routineId, { scheduledSlotAt: slotAt, catchUp, current });
    } catch (err) {
      if (this.retryAdmission({ err, routineId, slotAt, catchUp, current })) return;
      if (this.retryPersistenceFailure({ err, routineId, slotAt, catchUp, retry, current })) return;
      const error = err instanceof ScheduledRunPersistenceError ? err.originalError : err;
      this.reportFailure({ error, step: 'Run scheduled routine' }, { code: 'ROUTINE_RUN_FAILED' });
    }
    if (current()) this.rearmFromStore(routineId);
  }

  private retryAdmission({ err, routineId, slotAt, catchUp, current }: {
    err: unknown; routineId: string; slotAt: number; catchUp: boolean; current: () => boolean;
  }): boolean {
    if (err instanceof RoutineSlotPendingError) {
      this.retryPendingSlot({ routineId, slotAt, catchUp, current, delayMs: err.retryAfterMs });
      return true;
    }
    if (err instanceof RoutinePausedError) {
      this.retryHeldSlot({ routineId, slotAt, current });
      return true;
    }
    return false;
  }

  private retryPersistenceFailure({ err, routineId, slotAt, catchUp, retry, current }: {
    err: unknown; routineId: string; slotAt: number; catchUp: boolean; retry: number; current: () => boolean;
  }, _optional = {}): boolean {
    if (!(err instanceof ScheduledRunPersistenceError) || !current()) return false;
    const delayMs = [1000, 2000, 4000, 8000, 16000][retry];
    if (delayMs !== undefined) {
      const cancel = this.input.timers.schedule({ delayMs, callback: () => {
        if (current()) this.detach({ work: () => this.retrySlot(routineId, slotAt, catchUp, retry + 1), step: 'Retry scheduled routine' });
      } });
      this.armed.set(routineId, { cancel, slotAt });
      return true;
    }
    this.reportFailure({ error: err.originalError, step: 'Persist scheduled routine slot' }, { code: 'ROUTINE_SLOT_PERSIST_FAILED' });
    const cancel = this.input.timers.schedule({ delayMs: this.input.maxArmMs, callback: () => {
      if (current()) this.detach({ work: () => this.rearmFromStore(routineId), step: 'Rearm scheduled routine' });
    } });
    this.armed.set(routineId, { cancel, slotAt });
    return true;
  }

  private async retrySlot(routineId: string, slotAt: number, catchUp: boolean, retry: number): Promise<void> {
    if (this.ensureLease()) await this.fireSlot(routineId, slotAt, catchUp, retry);
  }

  private retryPendingSlot({ routineId, slotAt, catchUp, current, delayMs }: {
    routineId: string; slotAt: number; catchUp: boolean; current: () => boolean; delayMs: number;
  }): void {
    if (!current()) return;
    const cancel = this.input.timers.schedule({ delayMs, callback: () => {
      // Capacity waits preserve the already classified slot rather than applying missedRun again.
      if (current()) this.detach({ work: () => this.retrySlot(routineId, slotAt, catchUp, 0), step: 'Retry pending routine slot' });
    } });
    this.armed.set(routineId, { cancel, slotAt });
  }

  /** Keep the original durable slot while held; no run row or cadence advance exists yet. */
  private retryHeldSlot({ routineId, slotAt, current }: {
    routineId: string; slotAt: number; current: () => boolean;
  }, _optional = {}): void {
    if (!current()) return;
    const cancel = this.input.timers.schedule({ delayMs: this.input.maxArmMs, callback: () => {
      // A held routine may be disabled, deleted or rescheduled before approval arrives.
      if (current()) this.detach({ work: () => this.onTimer(routineId), step: 'Wake held routine' });
    } });
    this.armed.set(routineId, { cancel, slotAt });
  }

  private rearmFromStore(routineId: string): void {
    this.unschedule({ routineId });
    if (this.state !== 'owner' || !this.accepting) return;
    const routine = this.input.persistence.list().find((r) => r.id === routineId);
    if (routine?.enabled && routine.nextRunAt !== null) this.arm(routine, routine.nextRunAt);
  }

  nextRunAt({ routineId }: { routineId: string }): Date | null {
    const slotAt = this.armed.get(routineId)?.slotAt;
    return slotAt === undefined ? null : new Date(slotAt);
  }

  quiesce(_required = {}, _optional = {}): void {
    this.accepting = false;
    this.generation += 1;
    this.cancelArmed();
    this.cancelTimer(this.retry);
    this.pendingReady?.reject(new Error('Routine scheduling stopped before startup completed.'));
    this.pendingReady = undefined;
  }

  drainActive(_required = {}, { timeoutMs = 2000 } = {}): Promise<{ drained: boolean; pendingRunIds: string[] }> {
    const deadline = this.input.now() + timeoutMs;
    return new Promise((resolve) => {
      let cancel = () => {};
      const finish = () => {
        cancel(); this.drains.delete(finish);
        const pendingRunIds = this.input.pendingRunIds();
        resolve({ drained: pendingRunIds.length === 0, pendingRunIds });
      };
      this.drains.add(finish);
      const poll = () => {
        const pendingRunIds = this.input.pendingRunIds();
        if (pendingRunIds.length === 0 || this.input.now() >= deadline) {
          finish(); return;
        }
        cancel = this.input.timers.schedule({ delayMs: Math.min(50, deadline - this.input.now()), callback: poll });
      };
      poll();
    });
  }

  stop(_required = {}, { releaseLease = true } = {}): void {
    this.quiesce({}, {});
    const ownedLease = this.state === 'owner';
    this.state = 'stopped';
    this.cancelHeartbeat();
    for (const cancel of this.drains) cancel();
    if (releaseLease && ownedLease) this.input.persistence.releaseLease({ holderId: this.input.holderId }, {});
  }
}

/**
 * One in-flight attempt to fire a routine, threaded through the persistence steps of
 * {@link RoutineService.start_}. `scheduledSlotAt` is set only for a scheduled (not manual) fire —
 * its presence is what makes a persistence failure retryable against the same slot.
 */
export interface RoutineRunAttempt {
  routine: Routine;
  run: RoutineRun;
  runId: string;
  handlerStart: RoutineRunHandlerStart;
  scheduledSlotAt: number | undefined;
  insertOptions: { scheduledSlotAt?: number; holderId?: string; now?: number };
  current?: () => boolean;
}

export function claimStrategy(
  { routine, trigger, startedAt, runId, handlerStart, options }: {
    routine: Routine; trigger: RoutineRunTrigger; startedAt: number; runId: string; handlerStart: RoutineRunHandlerStart;
    options: { scheduledSlotAt?: number; catchUp?: boolean; current?: () => boolean };
  }, { holderId }: { holderId?: string | undefined } = {},
): RoutineRunAttempt {
  const run: RoutineRun = {
    id: runId,
    routineId: routine.id,
    trigger,
    status: 'running',
    projectId: handlerStart.projectId,
    conversationId: handlerStart.conversationId,
    agentRunId: handlerStart.agentRunId,
    startedAt,
    completedAt: null,
    summary: null,
    error: null,
    errorCode: null,
    ...(holderId !== undefined ? { catchUp: options.catchUp ?? false, slotAt: options.scheduledSlotAt ?? null,
      holderId, approvalState: 'none' as const, approvalRef: null, approvalSince: null,
      assistantMessageId: handlerStart.assistantMessageId ?? null } : {}),
  };
  return {
    routine,
    run,
    runId,
    handlerStart,
    scheduledSlotAt: options.scheduledSlotAt,
    insertOptions: holderId !== undefined ? { ...options, holderId, now: startedAt } : options,
    ...(options.current ? { current: options.current } : {}),
  };
}

