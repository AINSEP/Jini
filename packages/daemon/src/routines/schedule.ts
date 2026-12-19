/**
 * DST-safe wall-clock schedule math + input validation for {@link ./scheduler.js}'s
 * `RoutineService`. Ported verbatim (logic unchanged) from OD's `apps/daemon/src/routines.ts` —
 * see that module's own header comment, quoted in the porting proposal
 * (`ADS-memory/reports/proposals/PROP-http-route-packs-automation-routines-2026-07-21.md`), for
 * why this is "real, non-trivial, DST-safe timezone math... genuinely hard to get right and not
 * something to casually reinvent." Its only dependency is `Intl.DateTimeFormat`, which Node ships
 * with full-icu by default — no OD coupling.
 */
import type { RoutineProjectTarget, RoutineSchedule, Weekday } from './types.js';

// ---------- timezone math ----------

// The helpers live in ./timezone.js (a leaf cron.ts can import); re-exported here unchanged.
export { partsInTimezone, tzWallToUtcCandidates, tzWallToUtcGapFallback, tzWallToUtcGapTransition } from './timezone.js';
import { partsInTimezone, tzWallToUtcCandidates, tzWallToUtcGapTransition } from './timezone.js';
import { nextCronRunAt, parseCron } from './cron.js';
import { Cron } from 'croner';
import { RoutineScheduleError } from './routine-errors.js';

type LocalDate = Pick<ReturnType<typeof partsInTimezone>, 'year' | 'month' | 'day'>;

function startOfDateWithoutExactMidnight({ timezone, date, atUtc }: { timezone: string; date: LocalDate; atUtc: Date }): Date {
  let upper = atUtc.getTime();
  // Two days reach the previous date even across a long local day. Clamp to the Date range.
  let lower = Math.max(-8_640_000_000_000_000, upper - 2 * 24 * 60 * 60_000);
  while (lower < upper) {
    const middle = lower + Math.floor((upper - lower) / 2);
    const local = partsInTimezone({ timezone, atUtc: new Date(middle) });
    const sameDate = local.year === date.year && local.month === date.month && local.day === date.day;
    if (sameDate) upper = middle;
    else lower = middle + 1;
  }
  return new Date(lower);
}

/** The UTC instant of the local day's start. Invalid timezones or input dates throw as in {@link partsInTimezone}. */
export function localDayStart({ timezone, atUtc }: { readonly timezone: string; readonly atUtc: Date }): Date | null {
  const { year, month, day } = partsInTimezone({ timezone, atUtc });
  const midnight = { timezone, year, month, day, hour: 0, minute: 0 };
  // Use the first occurrence of an ambiguous midnight, or the post-gap instant if it was skipped.
  const first = tzWallToUtcCandidates(midnight)[0];
  if (first && partsInTimezone({ timezone, atUtc: first }).second === 0) return first;
  // Routine scheduling rounds offsets to minutes, so find the actual boundary for historical gaps.
  return startOfDateWithoutExactMidnight({ timezone, date: midnight, atUtc });
}

// ---------- next-fire calculation ----------

export function nextHourlyRunAt({ minute }: { readonly minute: number }, { now = new Date() }: { readonly now?: Date } = {}): Date {
  const next = new Date(now);
  next.setSeconds(0, 0);
  next.setMinutes(minute);
  if (next.getTime() <= now.getTime()) {
    next.setHours(next.getHours() + 1);
  }
  return next;
}

/**
 * Returns the next instant at which the wall-clock in `timezone` reads "HH:MM" on a day where
 * `predicate(weekday)` holds. Walks forward at most 14 calendar days as a safety bound (covers
 * any weekday-based pattern). Exported (unlike this module's other internal helpers) so its
 * 14-day-exhaustion fallback is directly unit-testable: every `predicate` `nextRunAtForSchedule`
 * actually passes (daily/weekdays/weekly) structurally guarantees a match within 7 days, making
 * that branch otherwise unreachable through the public schedule-kind API alone.
 */
/** Parses a strict "HH:MM" 24-hour wall time, returning `null` for any malformed or out-of-range value. */
function parseWallTime(time: string): { hour: number; minute: number } | null {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isFinite(minute) || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

/**
 * What one candidate calendar day yielded while walking forward:
 * fire at this instant, move to the next day, or abandon the walk entirely.
 */
type DayResolution =
  | { kind: 'fire'; at: Date }
  | { kind: 'next-day' }
  | { kind: 'abandon' };

/**
 * Resolves the requested wall time on one specific calendar day in `timezone` to the instant a
 * routine should fire, given that everything at or before `now` has already passed.
 *
 * `abandon` covers the case where the requested wall time cannot be represented as a `Date` at all
 * — see {@link nextWallTimeMatching} for when that actually happens.
 */
function resolveDayFireInstant(
  timezone: string,
  date: { year: number; month: number; day: number },
  hour: number,
  minute: number,
  now: Date,
): DayResolution {
  const candidates = tzWallToUtcCandidates({ timezone: timezone, year: date.year, month: date.month, day: date.day, hour: hour, minute: minute });
  // The cron DST rule (design §5 item 1), so `daily 01:30` and `30 1 * * *` fire at the same
  // instants. Spring-forward gap: the wall time does not exist today, so fire at the transition
  // instant, the first valid wall time after the gap (02:30 → 03:00 in Los Angeles). Fall-back
  // fold: the wall time happens twice, so fire once, at the first occurrence.
  const at = candidates.length === 0
    ? tzWallToUtcGapTransition({ timezone: timezone, year: date.year, month: date.month, day: date.day, hour: hour, minute: minute })
    : candidates[0]!;
  if (!at) return { kind: 'abandon' };
  return at.getTime() > now.getTime() ? { kind: 'fire', at } : { kind: 'next-day' };
}

export function nextWallTimeMatching({ timezone, time, predicate, now }: { readonly timezone: string; readonly time: string; readonly predicate: (weekday: Weekday) => boolean; readonly now: Date }
): Date | null {
  const wall = parseWallTime(time);
  if (!wall) return null;

  // Walk calendar day by calendar day in the target timezone, as cron does. Stepping `now` by 24
  // hours instead skipped a whole local date when `now` sat in the last hour before a 23-hour
  // spring-forward day (a daily 23:30 in New York, checked at 23:31 on 2026-03-07, came back as
  // 2026-03-09, never firing on 2026-03-08).
  const start = partsInTimezone({ timezone: timezone, atUtc: now });
  for (let offset = 0; offset < 14; offset += 1) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    if (!predicate(date.getUTCDay() as Weekday)) continue;
    const day = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    const resolution = resolveDayFireInstant(timezone, day, wall.hour, wall.minute, now);
    if (resolution.kind === 'fire') return resolution.at;
    // `abandon` means `tzWallToUtcGapTransition` returned null. Its own `catch` fires whenever the
    // Intl call inside it throws — which an invalid timezone causes, but so does an
    // unrepresentable instant. The latter is reachable from right here despite `timezone` being
    // proven valid by the `partsInTimezone` call before the loop: when `now` sits within a day of the
    // maximum representable `Date` (+275760-09-13), `Date.UTC(...)` for a later wall time that
    // same day overflows to `NaN`, `new Date(NaN)` makes `formatToParts` throw `RangeError`, and
    // both `tzWallToUtcCandidates` (hence the empty candidate list) and `tzWallToUtcGapTransition`
    // swallow it. No later day can succeed either, so give up rather than spin the remaining
    // iterations. Covered by a direct test in schedule.test.ts.
    if (resolution.kind === 'abandon') return null;
  }
  return null;
}

export function nextRunAtForSchedule({ schedule }: { readonly schedule: RoutineSchedule }, { now = new Date() }: { readonly now?: Date } = {}): Date | null {
  if (schedule.kind === 'hourly') {
    return nextHourlyRunAt({ minute: schedule.minute }, { now: now });
  }
  if (schedule.kind === 'daily') {
    return nextWallTimeMatching({ timezone: schedule.timezone, time: schedule.time, predicate: () => true, now: now });
  }
  if (schedule.kind === 'weekdays') {
    // Mon=1 .. Fri=5
    return nextWallTimeMatching({ timezone: schedule.timezone, time: schedule.time, predicate: (w) => w >= 1 && w <= 5, now: now });
  }
  if (schedule.kind === 'weekly') {
    return nextWallTimeMatching({ timezone: schedule.timezone, time: schedule.time, predicate: (w) => w === schedule.weekday, now: now });
  }
  if (schedule.kind === 'once') {
    // A once routine has exactly one slot; at or after it there is no next run.
    return schedule.at > now.getTime() ? new Date(schedule.at) : null;
  }
  if (schedule.kind === 'cron') {
    return nextScheduledCron(schedule, now);
  }
  return null;
}

// ---------- validation ----------

export function isValidWallTime({ time }: { readonly time: string }): boolean {
  return parseWallTime(time) !== null;
}

export function isValidTimezone({ tz }: { readonly tz: string }): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Every schedule kind that fires at a wall-clock time in a named timezone. */
type WallClockSchedule = Extract<RoutineSchedule, { kind: 'daily' | 'weekdays' | 'weekly' }>;

function validateHourlyMinute(minute: number): void {
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error('hourly.minute must be an integer 0-59');
  }
}

function validateWeekday(weekday: number): void {
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    throw new Error('weekly.weekday must be 0-6');
  }
}

function validateWallClockSchedule(schedule: WallClockSchedule): void {
  if (!isValidWallTime({ time: schedule.time })) {
    throw new Error(`Invalid time: ${schedule.time}`);
  }
  if (!isValidTimezone({ tz: schedule.timezone })) {
    throw new Error(`Invalid timezone: ${schedule.timezone}`);
  }
  if (schedule.kind === 'weekly') {
    validateWeekday(schedule.weekday);
  }
}

/** The last instant a JavaScript `Date` can hold (+275760-09-13T00:00:00.000Z). */
const MAX_DATE_MS = 8_640_000_000_000_000;

function validateTimezone(timezone: string): void {
  if (!isValidTimezone({ tz: timezone })) {
    throw new Error(`Invalid timezone: ${timezone}`);
  }
}

function validateOnceSchedule(schedule: Extract<RoutineSchedule, { kind: 'once' }>, now: Date | undefined): void {
  const { at } = schedule;
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0 || at > MAX_DATE_MS) {
    throw new Error(`once.at must be a positive integer of epoch milliseconds no later than ${MAX_DATE_MS}; got ${String(at)}`);
  }
  validateTimezone(schedule.timezone);
  if (now !== undefined && at <= now.getTime()) {
    throw new RoutineScheduleError({ code: 'ROUTINE_SCHEDULE_IN_PAST',
      detail: `once.at ${new Date(at).toISOString()} is not in the future (now ${now.toISOString()}); pick a later time` });
  }
}

function nextScheduledCron(schedule: Extract<RoutineSchedule, { kind: 'cron' }>, now: Date): Date | null {
  // Stored schedules without a dialect keep their existing wall-clock and DST rules.
  if (schedule.dialect === undefined) {
    return nextCronRunAt({ rule: parseCron(schedule.expression), timezone: schedule.timezone, now });
  }
  if (schedule.dialect !== 'extended') {
    throw new RoutineScheduleError({ code: 'ROUTINE_CRON_INVALID', detail: 'Unknown cron dialect' });
  }
  // Bound expression parsing before handing input to the extended grammar.
  if (typeof schedule.expression !== 'string' || schedule.expression.length > 1_024) {
    throw new RoutineScheduleError({ code: 'ROUTINE_CRON_INVALID', detail: 'Expected a cron expression of at most 1024 characters' });
  }
  try {
    // With no callback the parser only calculates dates and owns no timer.
    return new Cron(schedule.expression, { timezone: schedule.timezone }).nextRun(now);
  } catch (error) {
    throw new RoutineScheduleError({
      code: 'ROUTINE_CRON_INVALID', detail: error instanceof Error ? error.message : String(error),
    });
  }
}

function validateCronSchedule(schedule: Extract<RoutineSchedule, { kind: 'cron' }>, now: Date | undefined): void {
  validateTimezone(schedule.timezone);
  // A syntactically valid expression can still describe no reachable calendar date.
  if (nextScheduledCron(schedule, now ?? new Date()) === null) {
    throw new RoutineScheduleError({ code: 'ROUTINE_CRON_NEVER_FIRES', detail: `"${schedule.expression}" never matches a real date` });
  }
}

/**
 * Throws a specific error for a schedule that cannot be saved. Pass `now` when a person is creating
 * or editing the schedule: a `once` time at or before it is refused with `ROUTINE_SCHEDULE_IN_PAST`.
 * Leave it out when checking a stored row, which may legitimately hold a once time already passed.
 */
export function validateSchedule({ schedule }: { readonly schedule: RoutineSchedule }, { now }: { readonly now?: Date } = {}): void {
  if (!schedule || typeof schedule !== 'object') {
    throw new Error('schedule is required');
  }
  if (schedule.kind === 'hourly') {
    validateHourlyMinute(schedule.minute);
    return;
  }
  if (schedule.kind === 'daily' || schedule.kind === 'weekdays' || schedule.kind === 'weekly') {
    validateWallClockSchedule(schedule);
    return;
  }
  if (schedule.kind === 'once') {
    validateOnceSchedule(schedule, now);
    return;
  }
  if (schedule.kind === 'cron') {
    validateCronSchedule(schedule, now);
    return;
  }
  throw new Error(`Unsupported schedule kind: ${(schedule as { kind: string }).kind}`);
}

export function validateTarget({ target }: { readonly target: RoutineProjectTarget }): void {
  if (!target || typeof target !== 'object') {
    throw new Error('target is required');
  }
  if (target.mode === 'create_each_run') return;
  if (target.mode === 'reuse') {
    if (!target.projectId || typeof target.projectId !== 'string') {
      throw new Error('Reuse target requires a projectId');
    }
    return;
  }
  throw new Error(`Unsupported routine target mode: ${(target as { mode: string }).mode}`);
}
