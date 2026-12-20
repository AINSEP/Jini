import { describe, expect, it } from 'vitest';
import {
  CronExpressionError,
  cronExpressionError,
  cronPreview,
  formatCronRunTime,
  nextCronRunTimes,
  nextRunsForRule,
  parseCronExpression,
} from '../cron.js';

const errorFor = (expression: string): CronExpressionError => {
  try {
    parseCronExpression(expression);
  } catch (error) {
    if (error instanceof CronExpressionError) return error;
    throw error;
  }
  throw new Error(`expected "${expression}" to be rejected`);
};

describe('parseCronExpression', () => {
  it('parses every field into its allowed values', () => {
    const rule = parseCronExpression('30 9 * * *');
    expect(rule.expression).toBe('30 9 * * *');
    expect(rule.minutes).toEqual([30]);
    expect(rule.hours).toEqual([9]);
    expect(rule.daysOfMonth.size).toBe(31);
    expect(rule.months.size).toBe(12);
    expect(rule.daysOfWeek.size).toBe(7);
    expect(rule.dayOfMonthRestricted).toBe(false);
    expect(rule.dayOfWeekRestricted).toBe(false);
    expect(rule.lastDayOfMonth).toBe(false);
  });

  it('trims the expression at both ends, keeping it as written otherwise', () => {
    expect(parseCronExpression('  0  12  *  *  *  ').expression).toBe('0  12  *  *  *');
  });

  it('supports lists, ranges and steps', () => {
    const rule = parseCronExpression('5,10-20/5 */6 * * *');
    expect(rule.minutes).toEqual([5, 10, 15, 20]);
    expect(rule.hours).toEqual([0, 6, 12, 18]);
  });

  it('reads a bare start with a step as running to the field end', () => {
    expect(parseCronExpression('5/10 * * * *').minutes).toEqual([5, 15, 25, 35, 45, 55]);
  });

  it('accepts month and day names in any case, inside ranges too', () => {
    const rule = parseCronExpression('0 0 * jan-mar mon-fri');
    expect([...rule.months]).toEqual([1, 2, 3]);
    expect([...rule.daysOfWeek].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('reads 7 as Sunday and FRI-SUN as Friday to Sunday', () => {
    expect([...parseCronExpression('0 0 * * 7').daysOfWeek]).toEqual([0]);
    expect([...parseCronExpression('0 0 * * FRI-SUN').daysOfWeek].sort()).toEqual([0, 5, 6]);
  });

  it('supports L as the last day of the month', () => {
    const rule = parseCronExpression('0 0 L * *');
    expect(rule.lastDayOfMonth).toBe(true);
    expect(rule.minutes).toEqual([0]);
  });

  it('marks a day field restricted unless it is exactly *', () => {
    expect(parseCronExpression('0 0 */2 * *').dayOfMonthRestricted).toBe(true);
    expect(parseCronExpression('0 0 * * */2').dayOfWeekRestricted).toBe(true);
  });

  it('rejects a non-string and an empty expression', () => {
    expect(errorFor(null as unknown as string).code).toBe('CRON_INVALID');
    expect(errorFor('   ').message).toContain('must be a non-empty string');
  });

  it('rejects an expression longer than 256 characters', () => {
    expect(errorFor('*'.repeat(257)).message).toContain('at most 256 characters');
  });

  it('rejects macros, a 6th field and the wrong field count by name', () => {
    expect(errorFor('@daily').code).toBe('CRON_UNSUPPORTED');
    expect(errorFor('0 0 0 0 0 0').message).toContain('6th (seconds) field');
    expect(errorFor('0 0 0 0').message).toContain('has 4 fields; a cron expression needs 5');
    expect(errorFor('0').message).toContain('has 1 field;');
  });

  it('rejects an out-of-range value naming the field and range', () => {
    expect(errorFor('61 * * * *').message).toBe('CRON_INVALID: cron field "minute" has "61", outside 0-59, in "61 * * * *"');
    expect(errorFor('0 24 * * *').message).toContain('cron field "hour" has "24", outside 0-23');
    expect(errorFor('0 0 0 * *').message).toContain('cron field "day-of-month" has "0", outside 1-31');
  });

  it('refuses the Quartz tokens it does not support by name', () => {
    expect(errorFor('0 0 15W * *').message).toContain('"W" in "0 0 15W * *" is not supported');
    expect(errorFor('0 0 LW * *').message).toContain('"LW" in "0 0 LW * *" is not supported');
    expect(errorFor('0 0 L-2 * *').message).toContain('"L-2" in "0 0 L-2 * *" is not supported');
    expect(errorFor('0 0 5L * *').message).toContain('"5L" in "0 0 5L * *" is not supported');
    expect(errorFor('0 0 ? * *').message).toContain('"?" in "0 0 ? * *" is not supported');
    expect(errorFor('0 0 * * 5#2').message).toContain('"#" in "0 0 * * 5#2" is not supported');
  });

  it('rejects a word that is not a number or a known name', () => {
    expect(errorFor('0 0 * * MONDAY').message).toContain('cron field "day-of-week" has "MONDAY", which is not a number or a day name');
    expect(errorFor('0 0 * FUNDAY *').message).toContain('which is not a number or a month name');
    expect(errorFor('0M * * * *').message).toContain('cron field "minute" has "0M", which is not a number,');
  });

  it('rejects malformed items and ranges', () => {
    expect(errorFor('*-5 * * * *').message).toContain('which is not a valid value');
    expect(errorFor('1-2-3 * * * *').message).toContain('which is not a valid value');
    expect(errorFor('*/0 * * * *').message).toContain('whose step must be at least 1');
    expect(errorFor('10-5 * * * *').message).toContain('a range that starts after it ends');
    expect(errorFor('1,,2 * * * *').message).toContain('has an empty list item');
  });

  it('rejects a date no month can reach', () => {
    const error = errorFor('0 0 30 2 *');
    expect(error.code).toBe('CRON_NEVER_FIRES');
    expect(error.message).toBe('CRON_NEVER_FIRES: "0 0 30 2 *" never matches a real date');
  });
});

describe('cronExpressionError', () => {
  it('returns null for a valid expression and the coded message for an invalid one', () => {
    expect(cronExpressionError('0 9 * * MON-FRI')).toBeNull();
    expect(cronExpressionError('nope')).toContain('CRON_INVALID:');
  });
});

describe('nextRunsForRule / nextCronRunTimes', () => {
  const now = new Date('2026-01-01T08:00:00Z');

  it('returns the next runs strictly after now, in order', () => {
    expect(nextCronRunTimes({ expression: '0 9 * * *', timezone: 'UTC', now }).map((at) => at.toISOString()))
      .toEqual(['2026-01-01T09:00:00.000Z', '2026-01-02T09:00:00.000Z', '2026-01-03T09:00:00.000Z']);
  });

  it('honours the requested count and multiple runs on one day', () => {
    const runs = nextCronRunTimes({ expression: '*/15 * * * *', timezone: 'UTC', now: new Date('2026-01-01T10:07:00Z'), count: 3 });
    expect(runs.map((at) => at.toISOString())).toEqual(['2026-01-01T10:15:00.000Z', '2026-01-01T10:30:00.000Z', '2026-01-01T10:45:00.000Z']);
  });

  it('walks the wall clock in the given timezone, not UTC', () => {
    const runs = nextCronRunTimes({ expression: '0 9 * * *', timezone: 'America/New_York', now: new Date('2026-01-01T13:00:00Z'), count: 1 });
    // 09:00 EST is 14:00Z; 13:00Z is 08:00 local, so the same day still fires.
    expect(runs.map((at) => at.toISOString())).toEqual(['2026-01-01T14:00:00.000Z']);
  });

  it('keeps wall time across a DST change', () => {
    const runs = nextCronRunTimes({ expression: '0 9 * * *', timezone: 'America/New_York', now: new Date('2026-03-07T15:00:00Z'), count: 2 });
    // 15:00Z on Mar 7 is 10:00 EST, so the next 09:00 is Mar 8 in EDT (13:00Z), then Mar 9.
    expect(runs.map((at) => at.toISOString())).toEqual(['2026-03-08T13:00:00.000Z', '2026-03-09T13:00:00.000Z']);
  });

  it('matches either day field when both are restricted', () => {
    const fridayThe13th = nextCronRunTimes({ expression: '0 0 13 * FRI', timezone: 'UTC', now: new Date('2026-01-01T00:00:00Z'), count: 2 });
    const days = fridayThe13th.map((at) => at.toISOString().slice(0, 10));
    // Jan 2 is the first Friday; Jan 13 is a Tuesday.
    expect(days).toEqual(['2026-01-02', '2026-01-09']);
  });

  it('matches L in day-of-month against the real month length', () => {
    const runs = nextCronRunTimes({ expression: '0 0 L * *', timezone: 'UTC', now: new Date('2026-02-01T00:00:00Z'), count: 2 });
    expect(runs.map((at) => at.toISOString())).toEqual(['2026-02-28T00:00:00.000Z', '2026-03-31T00:00:00.000Z']);
  });

  it('returns fewer than count (none) when the search window is too short', () => {
    const rule = parseCronExpression('0 0 1 1 *');
    expect(nextRunsForRule({ rule, timezone: 'UTC', now: new Date('2026-01-02T00:00:00Z') }, { searchDays: 0 })).toEqual([]);
  });

  it('skips days whose month is not allowed', () => {
    const runs = nextCronRunTimes({ expression: '0 0 1 1 *', timezone: 'UTC', now: new Date('2026-01-02T00:00:00Z'), count: 1 });
    expect(runs.map((at) => at.toISOString())).toEqual(['2027-01-01T00:00:00.000Z']);
  });
});

describe('cronPreview', () => {
  it('previews three leap days even across the skipped century leap year', () => {
    const preview = cronPreview({ expression: '0 0 29 FEB *', timezone: 'UTC', now: new Date('2096-02-29T00:00Z') });
    expect(preview.runs.map(at => at.toISOString())).toEqual([
      '2104-02-29T00:00:00.000Z', '2108-02-29T00:00:00.000Z', '2112-02-29T00:00:00.000Z',
    ]);
  });

  it('moves fixed times to the transition but skips missing interval slots', () => {
    const options = { timezone: 'America/New_York', now: new Date('2026-03-08T06:59Z'), count: 1 };
    expect(cronPreview({ ...options, expression: '30 2 * * *' }).runs).toEqual([new Date('2026-03-08T07:00Z')]);
    expect(cronPreview({ ...options, expression: '15,45 2,3 * * *' }).runs).toEqual([new Date('2026-03-08T07:15Z')]);
  });

  it('includes both occurrences for intervals but only the first for fixed times', () => {
    const options = { timezone: 'America/New_York', now: new Date('2026-11-01T05:00Z') };
    expect(cronPreview({ ...options, expression: '0,30 1 * * *' }).runs.map(at => at.toISOString())).toEqual([
      '2026-11-01T05:30:00.000Z', '2026-11-01T06:00:00.000Z', '2026-11-01T06:30:00.000Z',
    ]);
    expect(cronPreview({ ...options, expression: '30 1 * * *', count: 2 }).runs).toEqual([
      new Date('2026-11-01T05:30Z'), new Date('2026-11-02T06:30Z'),
    ]);
  });

  it('returns the next runs for a valid expression', () => {
    const preview = cronPreview({ expression: '0 9 * * *', timezone: 'UTC', now: new Date('2026-01-01T08:00:00Z') });
    expect(preview.error).toBeNull();
    expect(preview.runs).toHaveLength(3);
  });

  it('returns the parse error instead of throwing', () => {
    const preview = cronPreview({ expression: '61 * * * *', timezone: 'UTC', now: new Date('2026-01-01T08:00:00Z') });
    expect(preview.runs).toEqual([]);
    expect(preview.error).toContain('CRON_INVALID: cron field "minute"');
  });

  it('names an unknown timezone instead of throwing Intl\'s own error', () => {
    const preview = cronPreview({ expression: '0 9 * * *', timezone: 'Mars/Base', now: new Date('2026-01-01T08:00:00Z') });
    expect(preview.runs).toEqual([]);
    expect(preview.error).toBe('ROUTINE_TIMEZONE_INVALID: Invalid timezone: Mars/Base');
  });
});

describe('formatCronRunTime', () => {
  it('formats a run in the schedule timezone', () => {
    expect(formatCronRunTime({ at: new Date('2026-01-01T09:00:00Z'), timezone: 'UTC' })).toBe('Thu, Jan 1, 2026, 9:00 AM');
  });

  it('falls back to the ISO instant for an unknown timezone', () => {
    expect(formatCronRunTime({ at: new Date('2026-01-01T09:00:00Z'), timezone: 'Mars/Base' })).toBe('2026-01-01T09:00:00.000Z');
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
  const runs = nextCronRunTimes({ expression, timezone: 'UTC', now: new Date('2026-01-08T00:00:00Z'), count: expected.length })
    .map((run) => run.toISOString());
  expect(runs).toEqual(expected);
});

it.each(['0 9 * JAN2 *', '0 9 * * */MON'])('rejects the malformed operand in %s', (expression) => {
  expect(() => parseCronExpression(expression)).toThrow(expect.objectContaining({ code: 'CRON_INVALID' }));
});
