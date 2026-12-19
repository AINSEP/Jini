import { DEFAULT_ROUTINE_GRACE_MS } from './missed-slots.js';
import type { SchedulerPort } from '../scheduler.js';
import { nextRunAtForSchedule, validateSchedule } from './schedule.js';

export interface DailyJobSlotStore {
  /** Returns the next pending slot in epoch milliseconds, or null before the first start. */
  read(): Promise<number | null>;
  /** Atomically persists the replacement only when the current slot equals expected. */
  advance(required: { expected: number | null; next: number }): Promise<boolean>;
}

export interface DailyJobRequired {
  readonly time: string;
  readonly timezone: string;
  readonly slots: DailyJobSlotStore;
  readonly timers: SchedulerPort;
  readonly now: () => number;
  readonly run: (required: { slotAt: number; catchUp: boolean }) => void | Promise<void>;
}

export interface DailyJob {
  /** Reconcile at startup or on a wake signal. Repeated concurrent calls share the same pass. */
  reconcile(): Promise<void>;
  /** Cancel future scheduling while letting an already claimed run finish. */
  stop(): void;
}

/** Run a daily job at local wall time and claim one overdue slot upon restart or wake.
 * The host owns the slot store for this job and should change its identity when the schedule changes.
 * A claim advances the schedule before executing, so a crash or failed job never causes a duplicate.
 */
export function createDailyJob(
  required: DailyJobRequired,
  { onError, retryMs = 30_000 }: { onError?: (required: { error: unknown }) => void; retryMs?: number } = {},
): DailyJob {
  const schedule = { kind: 'daily', time: required.time, timezone: required.timezone } as const;
  validateSchedule({ schedule });
  if (!Number.isSafeInteger(retryMs) || retryMs < 1 || retryMs > 2_147_483_647) {
    throw new RangeError('retryMs must be a positive native timer delay');
  }

  let stopped = false;
  let cancel: (() => void) | undefined;
  let active: Promise<void> | undefined;

  function arm(delayMs: number): void {
    // A pending storage read or handler may finish after stop.
    if (stopped) return;
    cancel = required.timers.schedule({ delayMs: Math.max(0, delayMs), callback: () => {
      void reconcile().catch(() => { /* The shared reconciliation path already reported the failure. */ });
    } });
  }

  function nextSlot(now: number): number {
    const next = nextRunAtForSchedule({ schedule }, { now: new Date(now) });
    if (next === null) throw new Error('No next daily slot for this clock');
    return next.getTime();
  }

  async function processSlot(slot: number | null, now: number): Promise<void> {
    // Existing future slots keep their exact instant across process restarts.
    if (slot !== null && slot > now) {
      arm(slot - required.now());
      return;
    }
    const next = nextSlot(now);
    const advanced = await required.slots.advance({ expected: slot, next });
    // A competing worker may already have advanced the slot. Refresh before arming its timer.
    if (!advanced) {
      arm(0);
      return;
    }
    // The first start only seeds the schedule. There is no prior slot to recover.
    if (slot !== null) await required.run({ slotAt: slot, catchUp: now - slot > DEFAULT_ROUTINE_GRACE_MS });
    arm(next - required.now());
  }

  async function pass(): Promise<void> {
    try {
      const slot = await required.slots.read();
      if (!stopped) await processSlot(slot, required.now());
    } catch (error) {
      arm(retryMs);
      try { onError?.({ error }); } catch { /* Reporter failures must not replace the job failure. */ }
      throw error;
    }
  }

  function reconcile(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (active) return active;
    cancel?.();
    cancel = undefined;
    active = pass().finally(() => { active = undefined; });
    return active;
  }

  return {
    reconcile,
    stop() {
      stopped = true;
      cancel?.();
      cancel = undefined;
    },
  };
}
