import { describe, expect, it } from 'vitest';
import { nextCronRunAt, parseCron } from '../cron.js';
import { RoutineScheduleError } from '../routine-errors.js';

/** The next fire strictly after `after`, as an ISO string (or `null`). */
function next({ expression, after, timezone = 'UTC' }: { expression: string; after: string; timezone?: string }): string | null {
  return nextCronRunAt({ rule: parseCron(expression), timezone, now: new Date(after) })?.toISOString() ?? null;
}

function verify({ expression, after, expected, timezone }: { expression: string; after: string; expected: string; timezone?: string }): void {
  expect(next({ expression, after, ...(timezone ? { timezone } : {}) }), `${expression} after ${after}`).toBe(new Date(expected).toISOString());
}

/** The error `parseCron` throws, so a test can assert both its code and its whole message. */
function parseError(expression: string): RoutineScheduleError {
  try {
    parseCron(expression);
  } catch (error) {
    if (error instanceof RoutineScheduleError) return error;
    throw error;
  }
  throw new Error(`parseCron accepted ${JSON.stringify(expression)}`);
}

const SUPPORTED = 'use a 5-field expression with *, lists, ranges, steps, month and day names, and L in day-of-month';

// Conformance: every case from one consumer's packages/scheduler/test/cron.test.mjs (croner-backed).
describe('consumer scheduler cron conformance', () => {
  it('matches five cron fields, lists, ranges, steps, names and day matching', () => {
    verify({ expression: '5,20,35 7-11/2 6 JAN,MAR *', after: '2026-01-06T07:05Z', expected: '2026-01-06T07:20Z' });
    verify({ expression: '5,20,35 7-11/2 6 JAN,MAR *', after: '2026-01-06T07:35Z', expected: '2026-01-06T09:05Z' });
    verify({ expression: '5,20,35 7-11/2 6 JAN,MAR *', after: '2026-01-06T12:00Z', expected: '2026-03-06T07:05Z' });
    verify({ expression: '*/15 8 * * MON-FRI', after: '2026-01-09T08:45Z', expected: '2026-01-12T08:00Z' });
    verify({ expression: '0 8 1 * MON', after: '2026-01-02T00:00Z', expected: '2026-01-05T08:00Z' });
    verify({ expression: '0 8 * * 7', after: '2026-01-02T00:00Z', expected: '2026-01-04T08:00Z' });
  });

  it('rejects each invalid expression with its code and exact text', () => {
    const cases: Array<[string, string]> = [
      ['0 0 * *', 'ROUTINE_CRON_INVALID: "0 0 * *" has 4 fields; a cron expression needs 5 (minute hour day-of-month month day-of-week)'],
      ['0 0 * * * *', `ROUTINE_CRON_UNSUPPORTED: a 6th (seconds) field in "0 0 * * * *" is not supported; ${SUPPORTED}`],
      ['60 0 * * *', 'ROUTINE_CRON_INVALID: cron field "minute" has "60", outside 0-59, in "60 0 * * *"'],
      ['0 24 * * *', 'ROUTINE_CRON_INVALID: cron field "hour" has "24", outside 0-23, in "0 24 * * *"'],
      ['0 0 0 * *', 'ROUTINE_CRON_INVALID: cron field "day-of-month" has "0", outside 1-31, in "0 0 0 * *"'],
      ['0 0 * 13 *', 'ROUTINE_CRON_INVALID: cron field "month" has "13", outside 1-12, in "0 0 * 13 *"'],
      ['0 0 * * 8', 'ROUTINE_CRON_INVALID: cron field "day-of-week" has "8", outside 0-7, in "0 0 * * 8"'],
      ['*/0 0 * * *', 'ROUTINE_CRON_INVALID: cron field "minute" has "*/0", whose step must be at least 1, in "*/0 0 * * *"'],
      ['10-2 0 * * *', 'ROUTINE_CRON_INVALID: cron field "minute" has "10-2", a range that starts after it ends, in "10-2 0 * * *"'],
      ['nope 0 * * *', 'ROUTINE_CRON_INVALID: cron field "minute" has "nope", which is not a number, in "nope 0 * * *"'],
    ];
    for (const [expression, message] of cases) {
      const error = parseError(expression);
      expect(error.message, expression).toBe(message);
      expect(error.code, expression).toBe(message.slice(0, message.indexOf(':')));
    }
  });

  it('rejects a date no month has', () => {
    const error = parseError('0 0 30 2 *');
    expect(error.code).toBe('ROUTINE_CRON_NEVER_FIRES');
    expect(error.message).toBe('ROUTINE_CRON_NEVER_FIRES: "0 0 30 2 *" never matches a real date');
  });

  it('rejects an invalid time zone with a code and specific text', () => {
    expect(() => next({ expression: '* * * * *', timezone: 'Mars/Base', after: '2026-01-01T00:00Z' })).toThrow(expect.objectContaining({
      code: 'ROUTINE_TIMEZONE_INVALID', message: 'ROUTINE_TIMEZONE_INVALID: Invalid timezone: Mars/Base',
    }));
  });

  it('moves a Los Angeles fixed time out of the spring gap and fires it once in the fall fold', () => {
    const timezone = 'America/Los_Angeles';
    verify({ expression: '30 2 * * *', timezone, after: '2026-03-08T09:00Z', expected: '2026-03-08T10:00Z' });
    verify({ expression: '30 1 * * *', timezone, after: '2026-11-01T07:00Z', expected: '2026-11-01T08:30Z' });
    verify({ expression: '30 1 * * *', timezone, after: '2026-11-01T08:30Z', expected: '2026-11-02T09:30Z' });
    verify({ expression: '*/30 1 * * *', timezone, after: '2026-11-01T08:30Z', expected: '2026-11-01T09:00Z' });
  });

  it('moves a London fixed time out of the spring gap and fires it once in the fall fold', () => {
    const timezone = 'Europe/London';
    verify({ expression: '30 1 * * *', timezone, after: '2026-03-29T00:00Z', expected: '2026-03-29T01:00Z' });
    verify({ expression: '30 1 * * *', timezone, after: '2026-10-25T00:00Z', expected: '2026-10-25T00:30Z' });
    verify({ expression: '30 1 * * *', timezone, after: '2026-10-25T00:30Z', expected: '2026-10-26T01:30Z' });
    verify({ expression: '*/30 1 * * *', timezone, after: '2026-10-25T00:30Z', expected: '2026-10-25T01:00Z' });
  });

  it('handles leap days and month ends', () => {
    verify({ expression: '0 12 29 FEB *', after: '2024-02-29T12:00Z', expected: '2028-02-29T12:00Z' });
    verify({ expression: '0 12 L * *', after: '2028-01-31T12:00Z', expected: '2028-02-29T12:00Z' });
    verify({ expression: '0 12 L * *', after: '2028-02-29T12:00Z', expected: '2028-03-31T12:00Z' });
    verify({ expression: '0 12 31 * *', after: '2026-04-01T00:00Z', expected: '2026-05-31T12:00Z' });
  });
});

describe('parseCron', () => {
  it('gives the out-of-range text the design names', () => {
    expect(parseError('61 * * * *').message).toBe('ROUTINE_CRON_INVALID: cron field "minute" has "61", outside 0-59, in "61 * * * *"');
  });

  it('reads month and day names in any case, inside ranges and lists', () => {
    const named = parseCron('0 8 * jan,Mar-mAY mon,Wed-fri');
    const numeric = parseCron('0 8 * 1,3-5 1,3-5');
    expect([...named.months].sort()).toEqual([...numeric.months].sort());
    expect([...named.daysOfWeek].sort()).toEqual([...numeric.daysOfWeek].sort());
    expect(next({ expression: '0 8 * jan,Mar-mAY mon,Wed-fri', after: '2026-01-06T09:00Z' })).toBe('2026-01-07T08:00:00.000Z');
  });

  it('treats MON-FRI exactly like 1-5', () => {
    expect([...parseCron('0 9 * * MON-FRI').daysOfWeek]).toEqual([...parseCron('0 9 * * 1-5').daysOfWeek]);
    for (const after of ['2026-01-02T09:00Z', '2026-01-03T00:00Z', '2026-01-05T10:00Z']) {
      expect(next({ expression: '0 9 * * MON-FRI', after })).toBe(next({ expression: '0 9 * * 1-5', after }));
    }
    // Friday 9 Jan 2026 09:00 is the last weekday fire before Monday.
    expect(next({ expression: '0 9 * * MON-FRI', after: '2026-01-09T09:00Z' })).toBe('2026-01-12T09:00:00.000Z');
  });

  it('reads 7 and a range ending in SUN as Sunday', () => {
    expect([...parseCron('0 0 * * 7').daysOfWeek]).toEqual([0]);
    expect([...parseCron('0 0 * * FRI-SUN').daysOfWeek].sort()).toEqual([0, 5, 6]);
    expect([...parseCron('0 0 * * 5-7').daysOfWeek].sort()).toEqual([0, 5, 6]);
  });

  it('accepts L with other days of the month', () => {
    verify({ expression: '0 12 1,L * *', after: '2028-02-01T12:00Z', expected: '2028-02-29T12:00Z' });
    verify({ expression: '0 12 1,L * *', after: '2028-02-29T12:00Z', expected: '2028-03-01T12:00Z' });
    verify({ expression: '0 12 1,L * *', after: '2028-03-01T12:00Z', expected: '2028-03-31T12:00Z' });
  });

  it('reads a step after a single number as running to the end of the field', () => {
    expect(parseCron('5/10 * * * *').minutes).toEqual([5, 15, 25, 35, 45, 55]);
  });

  it('matches either day field when both are restricted, as croner does', () => {
    // 2 Jan 2026 is a Friday: the day-of-week half matches before the 13th does.
    verify({ expression: '0 0 13 * FRI', after: '2026-01-01T00:00Z', expected: '2026-01-02T00:00Z' });
    // A stepped day-of-month is still restricted (Vixie would call `*/2` unrestricted).
    verify({ expression: '0 0 */2 * MON', after: '2026-01-03T00:00Z', expected: '2026-01-05T00:00Z' });
    // With day-of-week `*`, only the day of the month counts.
    verify({ expression: '0 0 13 * *', after: '2026-01-01T00:00Z', expected: '2026-01-13T00:00Z' });
  });

  it('refuses each unsupported token by name', () => {
    const cases: Array<[string, string]> = [
      ['0 0 15W * *', '"W" in "0 0 15W * *"'],
      ['0 0 LW * *', '"LW" in "0 0 LW * *"'],
      ['0 0 L-2 * *', '"L-2" in "0 0 L-2 * *"'],
      ['0 0 * * 5L', '"5L" in "0 0 * * 5L"'],
      ['0 0 * * 5#2', '"#" in "0 0 * * 5#2"'],
      ['0 0 ? * MON', '"?" in "0 0 ? * MON"'],
      ['@daily', '"@daily" in "@daily"'],
      ['@every 5m', '"@every" in "@every 5m"'],
      ['0 0 0 * * *', 'a 6th (seconds) field in "0 0 0 * * *"'],
    ];
    for (const [expression, subject] of cases) {
      const error = parseError(expression);
      expect(error.code, expression).toBe('ROUTINE_CRON_UNSUPPORTED');
      expect(error.message, expression).toBe(`ROUTINE_CRON_UNSUPPORTED: ${subject} is not supported; ${SUPPORTED}`);
    }
  });

  it('gives the spec text for W', () => {
    expect(parseError('0 0 15W * *').message).toBe(`ROUTINE_CRON_UNSUPPORTED: "W" in "0 0 15W * *" is not supported; ${SUPPORTED}`);
  });

  it('rejects other malformed input with ROUTINE_CRON_INVALID', () => {
    expect(parseError('').message).toBe('ROUTINE_CRON_INVALID: a cron expression must be a non-empty string');
    expect(parseError(7 as unknown as string).message).toBe('ROUTINE_CRON_INVALID: a cron expression must be a non-empty string');
    expect(parseError(`0 0 * * ${'1,'.repeat(130)}1`).message).toBe('ROUTINE_CRON_INVALID: a cron expression must be at most 256 characters; this one has 269');
    expect(parseError('5').message).toBe('ROUTINE_CRON_INVALID: "5" has 1 field; a cron expression needs 5 (minute hour day-of-month month day-of-week)');
    expect(parseError('1,,2 * * * *').message).toBe('ROUTINE_CRON_INVALID: cron field "minute" has an empty list item in "1,,2 * * * *"');
    expect(parseError('*-5 * * * *').message).toBe('ROUTINE_CRON_INVALID: cron field "minute" has "*-5", which is not a valid value, in "*-5 * * * *"');
    expect(parseError('0 0 * JUNE *').message).toBe('ROUTINE_CRON_INVALID: cron field "month" has "JUNE", which is not a number or a month name, in "0 0 * JUNE *"');
    expect(parseError('0 0 * WED *').message).toBe('ROUTINE_CRON_INVALID: cron field "month" has "WED", which is not a number or a month name, in "0 0 * WED *"');
    expect(parseError('0 0 * * MONDAY').message).toBe('ROUTINE_CRON_INVALID: cron field "day-of-week" has "MONDAY", which is not a number or a day name, in "0 0 * * MONDAY"');
    expect(parseError('0 0 * * 5-0').message).toBe('ROUTINE_CRON_INVALID: cron field "day-of-week" has "5-0", a range that starts after it ends, in "0 0 * * 5-0"');
  });

  it('only calls a date impossible when no allowed month reaches it', () => {
    expect(parseError('0 0 31 2,4 *').code).toBe('ROUTINE_CRON_NEVER_FIRES');
    // 31 April is impossible but 31 May is not; a restricted day-of-week also makes it fire.
    expect(() => parseCron('0 0 31 4,5 *')).not.toThrow();
    expect(() => parseCron('0 0 30 2 MON')).not.toThrow();
    expect(() => parseCron('0 0 29 2 *')).not.toThrow();
  });

  it('marks only one minute and one hour as a fixed time', () => {
    expect(parseCron('30 2 * * *').fixedTime).toBe(true);
    expect(parseCron('*/30 2 * * *').fixedTime).toBe(false);
    expect(parseCron('30 1,2 * * *').fixedTime).toBe(false);
  });
});

describe('nextCronRunAt', () => {
  it('skips a non-fixed time inside a spring gap, as croner does', () => {
    const timezone = 'America/Los_Angeles';
    // 02:00 and 02:30 do not exist on 8 March 2026; the next 02:00 is on 9 March (PDT).
    verify({ expression: '*/30 2 * * *', timezone, after: '2026-03-08T09:00Z', expected: '2026-03-09T09:00Z' });
    // 2:30 is skipped and 3:30 PDT still fires.
    verify({ expression: '30 2,3 * * *', timezone, after: '2026-03-08T09:00Z', expected: '2026-03-08T10:30Z' });
  });

  it('follows elapsed time through a fall fold for a non-fixed expression', () => {
    const timezone = 'America/Los_Angeles';
    verify({ expression: '30 * * * *', timezone, after: '2026-11-01T07:30Z', expected: '2026-11-01T08:30Z' });
    verify({ expression: '30 * * * *', timezone, after: '2026-11-01T08:30Z', expected: '2026-11-01T09:30Z' });
    verify({ expression: '30 * * * *', timezone, after: '2026-11-01T09:30Z', expected: '2026-11-01T10:30Z' });
  });

  it('moves a fixed midnight skipped by a gap to the transition itself', () => {
    // Santiago springs forward at 00:00 on 6 September 2026; 01:00 -03 is 04:00Z.
    verify({ expression: '0 0 * * *', timezone: 'America/Santiago', after: '2026-09-05T12:00Z', expected: '2026-09-06T04:00Z' });
  });

  it('reads wall time in a non-UTC zone without a transition', () => {
    verify({ expression: '0 9 * * MON-FRI', timezone: 'Asia/Tokyo', after: '2026-01-09T00:00Z', expected: '2026-01-12T00:00Z' });
    verify({ expression: '*/20 * * * *', timezone: 'Asia/Kolkata', after: '2026-01-09T00:05Z', expected: '2026-01-09T00:10Z' });
  });

  it('fires strictly after now', () => {
    verify({ expression: '* * * * *', after: '2026-01-01T09:59Z', expected: '2026-01-01T10:00Z' });
    verify({ expression: '* * * * *', after: '2026-01-01T09:59:30Z', expected: '2026-01-01T10:00Z' });
  });

  it('walks up to eight years, enough for 29 February across a skipped century leap year', () => {
    verify({ expression: '0 12 29 FEB *', after: '2096-02-29T12:00Z', expected: '2104-02-29T12:00Z' });
  });

  it('returns null once the search bound passes with no fire', () => {
    const rule = parseCron('0 12 29 FEB *');
    expect(nextCronRunAt({ rule, timezone: 'UTC', now: new Date('2024-03-01T00:00Z') }, { searchDays: 365 })).toBeNull();
    expect(nextCronRunAt({ rule, timezone: 'UTC', now: new Date('2024-03-01T00:00Z') })?.toISOString()).toBe('2028-02-29T12:00:00.000Z');
  });

  it('returns null rather than walking past the last representable date', () => {
    const rule = parseCron('0 12 29 FEB *');
    expect(nextCronRunAt({ rule, timezone: 'UTC', now: new Date(8_640_000_000_000_000 - 30 * 86_400_000) })).toBeNull();
    expect(nextCronRunAt({ rule, timezone: 'UTC', now: new Date(Number.NaN) })).toBeNull();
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
  const rule = parseCron(expression);
  const runs = expected.map(() => {
    now = nextCronRunAt({ rule, timezone: 'UTC', now })!;
    return now.toISOString();
  });
  expect(runs).toEqual(expected);
});

it.each(['0 9 * JAN2 *', '0 9 * * */MON'])('rejects the malformed operand in %s', (expression) => {
  expect(() => parseCron(expression)).toThrow(expect.objectContaining({ code: 'ROUTINE_CRON_INVALID' }));
});
