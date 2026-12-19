import { describe, expect, it } from 'vitest';
import { RoutineScheduleError } from '../routine-errors.js';
import { nextRunAtForSchedule, validateSchedule } from '../schedule.js';
import type { RoutineSchedule } from '../types.js';

const at = Date.parse('2026-12-14T09:00:00.000Z');
const once: RoutineSchedule = { kind: 'once', at, timezone: 'America/Los_Angeles' };

/** The error `validateSchedule` throws, so a test can assert its exact text. */
function validationError(schedule: RoutineSchedule, options: { now?: Date } = {}): Error {
  try {
    validateSchedule({ schedule }, options);
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error(`validateSchedule accepted ${JSON.stringify(schedule)}`);
}

describe('nextRunAtForSchedule for once', () => {
  it('returns at before it, and nothing at or after it', () => {
    expect(nextRunAtForSchedule({ schedule: once }, { now: new Date(at - 1) })?.toISOString()).toBe('2026-12-14T09:00:00.000Z');
    expect(nextRunAtForSchedule({ schedule: once }, { now: new Date(at) })).toBeNull();
    expect(nextRunAtForSchedule({ schedule: once }, { now: new Date(at + 60_000) })).toBeNull();
  });
});

describe('nextRunAtForSchedule for cron', () => {
  it('reads the expression as wall time in a non-UTC zone', () => {
    const schedule: RoutineSchedule = { kind: 'cron', expression: '30 9 * * MON-FRI', timezone: 'America/New_York' };
    // Friday 2026-12-11 09:30 EST is 14:30Z; after it the next weekday fire is Monday 14 December.
    expect(nextRunAtForSchedule({ schedule }, { now: new Date('2026-12-11T14:30:00.000Z') })?.toISOString()).toBe('2026-12-14T14:30:00.000Z');
    expect(nextRunAtForSchedule({ schedule }, { now: new Date('2026-12-14T14:29:00.000Z') })?.toISOString()).toBe('2026-12-14T14:30:00.000Z');
  });

  it('follows the cron DST rule across a fold', () => {
    const schedule: RoutineSchedule = { kind: 'cron', expression: '30 1 * * *', timezone: 'America/Los_Angeles' };
    expect(nextRunAtForSchedule({ schedule }, { now: new Date('2026-11-01T08:30:00.000Z') })?.toISOString()).toBe('2026-11-02T09:30:00.000Z');
  });
});

describe('validateSchedule for once', () => {
  it('accepts a future once, and a past once when no now is passed (a stored row)', () => {
    expect(() => validateSchedule({ schedule: once }, { now: new Date(at - 1) })).not.toThrow();
    expect(() => validateSchedule({ schedule: once })).not.toThrow();
  });

  it('refuses a once at or before now only when now is passed', () => {
    const error = validationError(once, { now: new Date('2026-12-14T09:05:12.000Z') });
    expect(error).toBeInstanceOf(RoutineScheduleError);
    expect((error as RoutineScheduleError).code).toBe('ROUTINE_SCHEDULE_IN_PAST');
    expect(error.message).toBe('ROUTINE_SCHEDULE_IN_PAST: once.at 2026-12-14T09:00:00.000Z is not in the future (now 2026-12-14T09:05:12.000Z); pick a later time');
    expect(validationError(once, { now: new Date(at) }).message).toBe('ROUTINE_SCHEDULE_IN_PAST: once.at 2026-12-14T09:00:00.000Z is not in the future (now 2026-12-14T09:00:00.000Z); pick a later time');
  });

  it('refuses an at that is not a positive safe integer inside the Date range', () => {
    for (const bad of [0, -5, 1.5, Number.NaN, 9_000_000_000_000_000, '1765702800000']) {
      const schedule = { kind: 'once', at: bad, timezone: 'UTC' } as unknown as RoutineSchedule;
      expect(validationError(schedule), String(bad)).toMatchObject({ code: 'ROUTINE_ONCE_INVALID', message: `ROUTINE_ONCE_INVALID: once.at must be a positive integer of epoch milliseconds no later than 8640000000000000; got ${String(bad)}` });
    }
  });

  it('rejects an unknown zone with a code and specific text', () => {
    expect(validationError({ kind: 'once', at, timezone: 'Mars/Base' })).toMatchObject({
      code: 'ROUTINE_TIMEZONE_INVALID', message: 'ROUTINE_TIMEZONE_INVALID: Invalid timezone: Mars/Base',
    });
  });
});

describe('validateSchedule for cron', () => {
  it('accepts a valid expression, with or without now', () => {
    const schedule: RoutineSchedule = { kind: 'cron', expression: '*/15 8-17 * * mon-fri', timezone: 'Europe/London' };
    expect(() => validateSchedule({ schedule })).not.toThrow();
    expect(() => validateSchedule({ schedule }, { now: new Date('2026-12-14T00:00:00.000Z') })).not.toThrow();
  });

  it('refuses a malformed, unsupported or never-firing expression with its code', () => {
    const cases: Array<[string, string]> = [
      ['61 * * * *', 'ROUTINE_CRON_INVALID: cron field "minute" has "61", outside 0-59, in "61 * * * *"'],
      ['0 0 15W * *', 'ROUTINE_CRON_UNSUPPORTED: "W" in "0 0 15W * *" is not supported; use a 5-field expression with *, lists, ranges, steps, month and day names, and L in day-of-month'],
      ['0 0 30 2 *', 'ROUTINE_CRON_NEVER_FIRES: "0 0 30 2 *" never matches a real date'],
    ];
    for (const [expression, message] of cases) {
      expect(validationError({ kind: 'cron', expression, timezone: 'UTC' }).message, expression).toBe(message);
    }
  });

  it('refuses an expression with no fire left before the end of the Date range', () => {
    const schedule: RoutineSchedule = { kind: 'cron', expression: '0 12 29 2 *', timezone: 'UTC' };
    expect(validationError(schedule, { now: new Date(8_640_000_000_000_000 - 30 * 86_400_000) }).message)
      .toBe('ROUTINE_CRON_NEVER_FIRES: "0 12 29 2 *" never matches a real date');
  });

  it('rejects an unknown zone with a code and specific text', () => {
    expect(validationError({ kind: 'cron', expression: '* * * * *', timezone: 'Mars/Base' })).toMatchObject({
      code: 'ROUTINE_TIMEZONE_INVALID', message: 'ROUTINE_TIMEZONE_INVALID: Invalid timezone: Mars/Base',
    });
  });
});

describe('validateSchedule for the existing kinds', () => {
  it('keeps every existing message, with or without now', () => {
    const now = new Date('2026-12-14T00:00:00.000Z');
    const cases: Array<[unknown, string]> = [
      [null, 'schedule is required'],
      [{ kind: 'hourly', minute: 60 }, 'hourly.minute must be an integer 0-59'],
      [{ kind: 'daily', time: '25:00', timezone: 'UTC' }, 'Invalid time: 25:00'],
      [{ kind: 'weekdays', time: '09:00', timezone: 'Mars/Base' }, 'Invalid timezone: Mars/Base'],
      [{ kind: 'weekly', time: '09:00', timezone: 'UTC', weekday: 7 }, 'weekly.weekday must be 0-6'],
      [{ kind: 'monthly' }, 'Unsupported schedule kind: monthly'],
    ];
    for (const [schedule, message] of cases) {
      expect(validationError(schedule as RoutineSchedule).message).toBe(message);
      expect(validationError(schedule as RoutineSchedule, { now }).message).toBe(message);
    }
    expect(() => validateSchedule({ schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' } }, { now })).not.toThrow();
  });
});

const grammarCases = [
  ['0 9 * * SUN-SUN', ['2026-01-11T09:00:00.000Z', '2026-01-18T09:00:00.000Z']],
  ['0 9 * * FRI-SUN', ['2026-01-09T09:00:00.000Z', '2026-01-10T09:00:00.000Z', '2026-01-11T09:00:00.000Z']],
  ['0 9 * * SUN-MON', ['2026-01-11T09:00:00.000Z', '2026-01-12T09:00:00.000Z']],
  ['0 9 * * 0-7', ['2026-01-08T09:00:00.000Z', '2026-01-09T09:00:00.000Z']],
  ['0 9 * Jan,2 0,FRI-SUN/2,2', ['2026-01-09T09:00:00.000Z', '2026-01-11T09:00:00.000Z', '2026-01-13T09:00:00.000Z']],
] as const;

it.each(grammarCases)('finds the next instants for %s', (expression, expected) => {
  let now = new Date('2026-01-08T00:00:00Z');
  const schedule = { kind: 'cron', expression, timezone: 'UTC' } as const;
  validateSchedule({ schedule }, { now });
  const runs = expected.map(() => {
    now = nextRunAtForSchedule({ schedule }, { now })!;
    return now.toISOString();
  });
  expect(runs).toEqual(expected);
});

it.each(['0 9 * JAN2 *', '0 9 * * */MON'])('rejects the malformed operand in %s', (expression) => {
  expect(() => validateSchedule({ schedule: { kind: 'cron', expression, timezone: 'UTC' } })).toThrow(expect.objectContaining({ code: 'ROUTINE_CRON_INVALID' }));
});
