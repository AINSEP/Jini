import type { SchedulerPort } from '../scheduler.js';
import type { RoutineDeliveryPort, RoutineDeliveryReceipt, RoutineNotification } from './handlers.js';
import type { Routine, RoutinePersistence, RoutineRun, RoutineRunCompletion } from './types.js';

const pendingKey = 'routineDeliveryPending';
const retryDelays = [1_000, 5_000, 30_000] as const;

interface PendingDelivery {
  routine: Routine;
  notify: RoutineNotification;
  outcome: RoutineRunCompletion;
  retries: number;
  nextAt: number;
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
    for (const run of this.input.persistence.listPendingDeliveryRuns?.() ?? this.pending.values()) this.arm(run);
  }

  enqueue(run: RoutineRun, routine: Routine, outcome: RoutineRunCompletion, notify: RoutineNotification): void {
    const state: PendingDelivery = { routine, notify, outcome, retries: 0, nextAt: this.input.now() };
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
    this.inFlight.add(run.id);
    try {
      const receipt = await this.send(run, state).catch(async error => {
        if (this.isAvailable()) await this.fail(run, state, error);
        return undefined;
      });
      if (receipt !== undefined && this.isAvailable()) {
        await this.finish(run, state, { ...publicRoutineRefs(run.refs), delivery: receipt.ref, ...(receipt.deliveredBy ? { deliveredBy: receipt.deliveredBy } : {}) });
      }
    } catch (error) {
      // Persistence failures keep the durable checkpoint for the next ownership reconciliation.
      this.pending.delete(run.id);
      throw error;
    } finally {
      this.inFlight.delete(run.id);
      const next = this.pending.get(run.id);
      if (next) this.arm(next);
    }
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

  private checkpoint(run: RoutineRun, patch: Partial<RoutineRun>): void {
    const { persistence } = this.input;
    if (persistence.updatePendingDelivery) persistence.updatePendingDelivery({ id: run.id, patch });
    else persistence.updateRun({ id: run.id, patch });
  }

  private async finish(run: RoutineRun, state: PendingDelivery, refs: Record<string, string>): Promise<void> {
    const { outcome, routine } = state;
    // Disable before clearing the checkpoint so a crash can finish the same operation on restart.
    if (run.trigger === 'scheduled' && routine.schedule.kind === 'once') await this.input.disableOnce(routine);
    this.checkpoint(run, {
      status: outcome.status, summary: outcome.summary ?? null, error: outcome.error ?? null,
      errorCode: outcome.errorCode ?? null, completedAt: this.input.now(), refs,
    });
    this.pending.delete(run.id);
  }
}
