/**
 * The window of slots a `missedRun: 'skip'` routine missed, for its one `skipped` run record.
 * Pure, so the count and the summary text are testable without a scheduler.
 */
import { nextRunAtForSchedule } from './schedule.js';
import type { RoutineSchedule } from './types.js';

/** Small timer delays count as an ordinary fire. */
export const DEFAULT_ROUTINE_GRACE_MS = 60_000;

/**
 * Counting stops here. A minute cron that slept for a month has 43,200 missed slots, and each
 * next-slot step of a cron or a daily schedule costs about a millisecond, so walking them all
 * would hold the reconcile for seconds: past this many, the summary says "at least".
 */
export const MISSED_SLOT_COUNT_LIMIT = 1_000;

export interface MissedSlotWindow {
  /** Slots from `firstSlotAt` to `lastSlotAt`, both counted; at most {@link MISSED_SLOT_COUNT_LIMIT}. */
  missedCount: number;
  firstSlotAt: number;
  lastSlotAt: number;
  /** True when counting stopped at the limit, so more slots were missed than `missedCount`. */
  capped: boolean;
}

/** Counts the slots from `firstSlotAt` (already due) up to and including `now`. */
export function missedSlotWindow(
  { schedule, firstSlotAt, now }: { schedule: RoutineSchedule; firstSlotAt: number; now: number },
  { limit = MISSED_SLOT_COUNT_LIMIT }: { limit?: number } = {},
): MissedSlotWindow {
  let missedCount = 1;
  let lastSlotAt = firstSlotAt;
  for (;;) {
    const next = nextRunAtForSchedule({ schedule }, { now: new Date(lastSlotAt) })?.getTime();
    if (next === undefined || next > now) return { missedCount, firstSlotAt, lastSlotAt, capped: false };
    if (missedCount === limit) return { missedCount, firstSlotAt, lastSlotAt, capped: true };
    missedCount += 1;
    lastSlotAt = next;
  }
}

/** The skipped run's summary line, in plain words. */
export function describeSkippedSlots({ missedCount, capped }: Pick<MissedSlotWindow, 'missedCount' | 'capped'>): string {
  const count = capped ? `at least ${missedCount}` : String(missedCount);
  const runs = missedCount === 1 ? 'run' : 'runs';
  return `Skipped ${count} missed ${runs}: this routine is set to skip runs it missed.`;
}
