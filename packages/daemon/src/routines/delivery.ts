import type { SchedulerPort } from '../scheduler.js';
import type { RoutineDeliveryPort, RoutineDeliveryReceipt, RoutineMatch, RoutineNotification } from './handlers.js';
import type { Routine, RoutinePersistence, RoutineRun, RoutineRunCompletion } from './types.js';

import { selectNewMatches } from './reported-matches.js';

const pendingKey = 'routineDeliveryPending';
const retryDelays = [1_000, 5_000, 30_000] as const;

interface PendingDelivery {
  routine: Routine;
  notify: RoutineNotification;
  outcome: RoutineRunCompletion;
  retries: number;
  nextAt: number;
  matches?: readonly RoutineMatch[];
  reportedMatchKeys?: readonly string[];
}

interface DeliveryInput {
  persistence: RoutinePersistence;
  delivery?: RoutineDeliveryPort | undefined;
  now: () => number;
  timers: SchedulerPort;
  owned: () => boolean;
  disableOnce: (routine: Routine) => void | Promise<void>;
  report: (error: unknown) => void;
}

export function publicRoutineRefs(refs?: Record<string, string>): Record<string, string> | undefined {
  const visible = Object.fromEntries(Object.entries(refs ?? {}).filter(([key]) => key !== pendingKey));
  return Object.keys(visible).length ? visible : undefined;
}

export class RoutineDelivery {
  private readonly pending = new Map<string, RoutineRun>();
  private readonly inFlight = new Set<string>();
  private readonly matchingRoutines = new Set<string>();
  private paused = false;
  private readonly alarms = new Map<string, () => void>();

  constructor(private readonly input: DeliveryInput) {}

  stop(): void {
    this.paused = true;
    for (const cancel of this.alarms.values()) cancel();
    this.alarms.clear();
  }

  resume(): void {
    this.paused = false;
    for (const run of this.input.persistence.listPendingDeliveryRuns?.() ?? this.pending.values()) {
      // Restored checkpoints participate in the same per-routine queue as new deliveries.
      this.pending.set(run.id, run);
      this.arm(run);
    }
  }

  assertMatchStorage(): void {
    const { persistence } = this.input;
    // Treat a missing host ledger as a configuration failure so results are not repeatedly sent.
    if (!persistence.readReportedMatches || !persistence.updatePendingDelivery) {
      throw new Error('New-match notifications require routine match storage.');
    }
  }

  enqueue(run: RoutineRun, routine: Routine, outcome: RoutineRunCompletion, notify: RoutineNotification,
    { matches }: { matches?: readonly RoutineMatch[] | undefined } = {}): void {
    const { status, summary, error, errorCode } = outcome;
    const completion: RoutineRunCompletion = { status, ...(summary === undefined ? {} : { summary }),
      ...(error === undefined ? {} : { error }), ...(errorCode === undefined ? {} : { errorCode }) };
    const state: PendingDelivery = { routine, notify, outcome: completion, retries: 0, nextAt: this.input.now(),
      ...(matches ? { matches } : {}) };

    const queued: RoutineRun = { ...run, refs: this.refs(run, state) };
    // Checkpoint before calling a channel. A crashed attempt resumes with the same idempotency key.
    this.input.persistence.updateRun({ id: run.id, patch: queued });
    this.pending.set(run.id, queued);
    this.arm(queued);
  }

  private isAvailable(): boolean {
    return !this.paused && this.input.owned();
  }

  private refs(run: RoutineRun, state: PendingDelivery): Record<string, string> {
    return { ...run.refs, [pendingKey]: JSON.stringify(state) };
  }

  private arm(run: RoutineRun): void {
    if (this.inFlight.has(run.id) || this.alarms.has(run.id) || !this.isAvailable()) return;
    const saved = run.refs?.[pendingKey];
    if (!saved) return;
    const state = JSON.parse(saved) as PendingDelivery;
    const delayMs = state.nextAt - this.input.now();
    const launch = () => {
      this.alarms.delete(run.id);
      void this.deliver(run, state).catch(this.input.report);
    };
    if (delayMs <= 0) launch();
    else this.alarms.set(run.id, this.input.timers.schedule({ delayMs, callback: launch }));
  }

  private async deliver(run: RoutineRun, state: PendingDelivery): Promise<void> {
    if (!this.isAvailable()) return;
    const matched = state.matches !== undefined || state.reportedMatchKeys !== undefined;
    // Only one notice can select and commit new keys for a routine at a time.
    if (matched && this.matchingRoutines.has(run.routineId)) return;
    // The first active notice owns this routine's match-selection pass.
    if (matched) this.matchingRoutines.add(run.routineId);
    this.inFlight.add(run.id);
    try {
      await this.deliverSelected(run, state);
    } catch (error) {
      // Persistence failures keep the durable checkpoint for the next ownership reconciliation.
      this.pending.delete(run.id);
      throw error;
    } finally {
      this.inFlight.delete(run.id);
      this.continueDelivery(run, matched);
    }
  }

  private async deliverSelected(run: RoutineRun, state: PendingDelivery): Promise<void> {
    const chosen = this.pickMatches(run, state);
    // A successful check with only previously reported items completes quietly.
    if (!chosen) {
      await this.finish(run, state, publicRoutineRefs(run.refs) ?? {});
      return;
    }
    const receipt = await this.send(run, chosen).catch(async error => {
      // The successor owns the pending notice if the lease changed during delivery.
      if (this.isAvailable()) await this.fail(run, chosen, error);
      return undefined;
    });
    if (receipt !== undefined && this.isAvailable()) {
      await this.finish(run, chosen, { ...publicRoutineRefs(run.refs), delivery: receipt.ref, ...(receipt.deliveredBy ? { deliveredBy: receipt.deliveredBy } : {}) });
    }
  }

  private continueDelivery(run: RoutineRun, matched: boolean): void {
    // Match deliveries also wake anything queued behind this run.
    if (matched) return this.releaseMatchDelivery(run.routineId);
    const next = this.pending.get(run.id);
    // A completed delivery removes its pending entry, while a scheduled retry keeps it.
    if (next) this.arm(next);
  }

  private releaseMatchDelivery(routineId: string): void {
    this.matchingRoutines.delete(routineId);
    for (const next of this.pending.values()) {
      // The currently active run may have left another delivery waiting for the same ledger.
      if (next.routineId === routineId) this.arm(next);
    }
  }

  private pickMatches(run: RoutineRun, state: PendingDelivery): PendingDelivery | undefined {
    // A durable retry must send the same payload with the same run id.
    if (!state.matches) return state;
    this.assertMatchStorage();
    const previous = this.input.persistence.readReportedMatches!({ routineId: run.routineId });
    const matches = selectNewMatches(state.matches, previous);
    // The caller settles quietly instead of contacting the host for an empty notification.
    if (!matches.length) return undefined;
    const next: PendingDelivery = {
      routine: state.routine, outcome: state.outcome, retries: state.retries, nextAt: state.nextAt,
      notify: { ...state.notify, items: matches.map(({ title, url }) => ({ title, ...(url === undefined ? {} : { url }) })) },
      reportedMatchKeys: matches.map(({ key }) => key),
    };
    this.checkpoint(run, { refs: this.refs(run, next) });
    return next;
  }

  private async send(run: RoutineRun, { routine, notify }: PendingDelivery): Promise<RoutineDeliveryReceipt> {
    const { delivery } = this.input;
    if (!delivery) throw new Error('no routine delivery port is configured');
    const { channels = [], severity = 'normal', meta } = routine.delivery ?? {};
    const sanitized = { ...run };
    const refs = publicRoutineRefs(run.refs);
    if (refs) sanitized.refs = refs;
    else delete sanitized.refs;
    return delivery.deliver({ routine, run: sanitized, ...notify, channels, severity, ...(meta ? { meta } : {}) });
  }

  private async fail(run: RoutineRun, state: PendingDelivery, error: unknown): Promise<void> {
    const code = 'ROUTINE_DELIVERY_FAILED';
    this.input.report(error);
    const scheduledOnce = run.trigger === 'scheduled' && state.routine.schedule.kind === 'once';
    const delay = scheduledOnce ? retryDelays[state.retries] : undefined;
    // Retry only the delivery operation. The job itself may have performed a side effect.
    if (delay !== undefined) {
      const next = { ...state, retries: state.retries + 1, nextAt: this.input.now() + delay };
      const refs = this.refs(run, next);
      this.checkpoint(run, { status: 'failed', error: `${code}: could not deliver the routine result; delivery will retry`, errorCode: code, refs });
      this.pending.set(run.id, { ...run, refs });
      return;
    }
    await this.finish(run, { ...state, outcome: {
      status: 'failed', errorCode: code, error: `${code}: could not deliver the routine result; check the configured notification channels and try again`,
    } }, publicRoutineRefs(run.refs) ?? {});
  }

  private checkpoint(run: RoutineRun, patch: Partial<RoutineRun>, reportedMatchKeys?: readonly string[]): void {
    const { persistence } = this.input;
    if (persistence.updatePendingDelivery) persistence.updatePendingDelivery({ id: run.id, patch, ...(reportedMatchKeys ? { reportedMatchKeys } : {}) });
    else persistence.updateRun({ id: run.id, patch });
  }

  private async finish(run: RoutineRun, state: PendingDelivery, refs: Record<string, string>): Promise<void> {
    const { outcome, routine } = state;
    // Disable before clearing the checkpoint so a crash can finish the same operation on restart.
    if (run.trigger === 'scheduled' && routine.schedule.kind === 'once') await this.input.disableOnce(routine);
    this.checkpoint(run, {
      status: outcome.status, summary: outcome.summary ?? null, error: outcome.error ?? null,
      errorCode: outcome.errorCode ?? null, completedAt: this.input.now(), refs,
    }, outcome.status === 'succeeded' ? state.reportedMatchKeys : undefined);
    this.pending.delete(run.id);
  }
}
