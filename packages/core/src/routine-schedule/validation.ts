import { RoutineScheduleError } from './routine-errors.js';

/** The last instant a JavaScript `Date` can hold (+275760-09-13T00:00:00.000Z). */
const MAX_DATE_MS = 8_640_000_000_000_000;

export function isValidTimezone({ tz }: { readonly tz: string }): boolean {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function validateRoutineTimezone(timezone: string): void {
  if (!isValidTimezone({ tz: timezone })) {
    throw new RoutineScheduleError({ code: 'ROUTINE_TIMEZONE_INVALID', detail: `Invalid timezone: ${timezone}` });
  }
}

export function isWholeScheduleInstant(at: unknown): at is number {
  return typeof at === 'number' && Number.isSafeInteger(at);
}

export function isValidOnceInstant(at: unknown): at is number {
  return isWholeScheduleInstant(at) && at > 0 && at <= MAX_DATE_MS;
}

export function validateOnceInstant(at: unknown): asserts at is number {
  if (!isValidOnceInstant(at)) {
    throw new RoutineScheduleError({
      code: 'ROUTINE_ONCE_INVALID',
      detail: `once.at must be a positive integer of epoch milliseconds no later than ${MAX_DATE_MS}; got ${String(at)}`,
    });
  }
}

export function validateFutureOnceInstant(at: number, now: Date): void {
  if (at <= now.getTime()) {
    throw new RoutineScheduleError({
      code: 'ROUTINE_SCHEDULE_IN_PAST',
      detail: `once.at ${new Date(at).toISOString()} is not in the future (now ${now.toISOString()}); pick a later time`,
    });
  }
}
