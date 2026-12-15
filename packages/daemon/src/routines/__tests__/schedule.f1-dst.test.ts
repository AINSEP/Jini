import { describe, expect, it } from 'vitest';
import type { RoutineSchedule } from '../types.js';
import { isValidWallTime, nextRunAtForSchedule, nextWallTimeMatching, tzWallToUtcCandidates, tzWallToUtcGapFallback, tzWallToUtcGapTransition } from '../schedule.js';

// F1 fix wave (Stryker L8 §4 routines/schedule.ts:90-143 — offset sign, probe ±12h, sort,
// `>` tie-break, dedupe). DST overlap/gap in a west-of-UTC and an east-of-UTC zone. Since slice 1b
// the presets follow the cron DST rule: a gap fires at the transition, a fold fires once.
const iso = (dates: readonly Date[]) => dates.map((d) => d.toISOString());
const wall = (timezone: string, y: number, mo: number, d: number, h: number, mi: number) => ({ timezone, year: y, month: mo, day: d, hour: h, minute: mi });

describe('tzWallToUtcCandidates', () => {
  it('ordinary wall time east of UTC → exactly one instant (Asia/Shanghai, +08:00)', () => {
    expect(iso(tzWallToUtcCandidates(wall('Asia/Shanghai', 2026, 1, 1, 9, 0)))).toEqual(['2026-01-01T01:00:00.000Z']);
  });
  it('ordinary wall time west of UTC → exactly one instant (America/New_York, -05:00)', () => {
    expect(iso(tzWallToUtcCandidates(wall('America/New_York', 2026, 1, 15, 9, 30)))).toEqual(['2026-01-15T14:30:00.000Z']);
  });
  it('fall-back overlap (New York 01:30 on 2026-11-01) → BOTH instants, ascending, de-duplicated', () => {
    expect(iso(tzWallToUtcCandidates(wall('America/New_York', 2026, 11, 1, 1, 30)))).toEqual(['2026-11-01T05:30:00.000Z', '2026-11-01T06:30:00.000Z']);
  });
  it('fall-back overlap east of UTC (Berlin 02:30 on 2026-10-25) → both, ascending', () => {
    expect(iso(tzWallToUtcCandidates(wall('Europe/Berlin', 2026, 10, 25, 2, 30)))).toEqual(['2026-10-25T00:30:00.000Z', '2026-10-25T01:30:00.000Z']);
  });
  it('spring-forward gap (New York 02:30 on 2026-03-08) → no instant', () => {
    expect(tzWallToUtcCandidates(wall('America/New_York', 2026, 3, 8, 2, 30))).toEqual([]);
  });
  it('an invalid timezone → []', () => {
    expect(tzWallToUtcCandidates(wall('Not/AZone', 2026, 1, 1, 0, 0))).toEqual([]);
  });
});

describe('tzWallToUtcGapFallback', () => {
  it('New York gap 02:30 → the LATER probe (07:30Z = 03:30 EDT), never the hour-early one', () => {
    expect(tzWallToUtcGapFallback(wall('America/New_York', 2026, 3, 8, 2, 30))?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });
  it('Berlin gap 02:30 on 2026-03-29 → 01:30Z (03:30 CEST)', () => {
    expect(tzWallToUtcGapFallback(wall('Europe/Berlin', 2026, 3, 29, 2, 30))?.toISOString()).toBe('2026-03-29T01:30:00.000Z');
  });
  it('an invalid timezone → null', () => {
    expect(tzWallToUtcGapFallback(wall('Not/AZone', 2026, 1, 1, 0, 0))).toBeNull();
  });
});

describe('tzWallToUtcGapTransition', () => {
  it('Los Angeles gap 02:30 on 2026-03-08 → the transition, 10:00Z (03:00 PDT)', () => {
    expect(tzWallToUtcGapTransition(wall('America/Los_Angeles', 2026, 3, 8, 2, 30))?.toISOString()).toBe('2026-03-08T10:00:00.000Z');
  });
  it('London gap 01:30 on 2026-03-29 → the transition, 01:00Z (02:00 BST)', () => {
    expect(tzWallToUtcGapTransition(wall('Europe/London', 2026, 3, 29, 1, 30))?.toISOString()).toBe('2026-03-29T01:00:00.000Z');
  });
  it('Berlin gap 02:30 on 2026-03-29 (east of UTC) → the transition, 01:00Z (03:00 CEST)', () => {
    expect(tzWallToUtcGapTransition(wall('Europe/Berlin', 2026, 3, 29, 2, 30))?.toISOString()).toBe('2026-03-29T01:00:00.000Z');
  });
  it('an invalid timezone → null', () => {
    expect(tzWallToUtcGapTransition(wall('Not/AZone', 2026, 1, 1, 0, 0))).toBeNull();
  });
});

describe('nextWallTimeMatching across DST', () => {
  const daily = (time: string, now: string, timezone = 'America/New_York') => nextWallTimeMatching({ timezone, time, predicate: () => true, now: new Date(now) })?.toISOString() ?? null;
  it('overlap day: before the first occurrence fires at the first', () => {
    expect(daily('01:30', '2026-11-01T05:00:00.000Z')).toBe('2026-11-01T05:30:00.000Z');
  });
  // Slice 1b (design §5 item 1): presets follow the cron DST rule, so a fold fires once, at the
  // first occurrence (this used to fire again at the second occurrence, 2026-11-01T06:30Z).
  it('overlap day: after the first occurrence → next day (a fold fires once)', () => {
    expect(daily('01:30', '2026-11-01T05:30:00.000Z')).toBe('2026-11-02T06:30:00.000Z');
  });
  it('overlap day: exactly at the second → next day (strictly after now)', () => {
    expect(daily('01:30', '2026-11-01T06:30:00.000Z')).toBe('2026-11-02T06:30:00.000Z');
  });
  // Slice 1b: a gap time fires at the transition instant, 03:00 EDT (it used to be 03:30 EDT, 07:30Z).
  it('gap day: fires today at the transition instant; once past it, tomorrow', () => {
    expect(daily('02:30', '2026-03-08T05:00:00.000Z')).toBe('2026-03-08T07:00:00.000Z');
    expect(daily('02:30', '2026-03-08T07:30:00.000Z')).toBe('2026-03-09T06:30:00.000Z');
  });
  it.each(['2:30', '24:00', '12:60', '12:3', ' 12:30', '12:30\n', ''])('malformed time %j → null', (time) => {
    expect(daily(time, '2026-01-01T00:00:00.000Z')).toBeNull();
    expect(isValidWallTime({ time })).toBe(false);
  });
  it.each(['00:00', '23:59'])('boundary time %s is valid', (time) => {
    expect(isValidWallTime({ time })).toBe(true);
  });
});

describe('nextRunAtForSchedule — weekday predicates', () => {
  // 2026-01-02 is a Friday, 2026-01-03 Saturday, 2026-01-05 Monday (UTC).
  it('weekdays skips Saturday and Sunday', () => {
    expect(nextRunAtForSchedule({ schedule: { kind: 'weekdays', timezone: 'UTC', time: '09:00' } as never }, { now: new Date('2026-01-02T10:00:00Z') })?.toISOString()).toBe('2026-01-05T09:00:00.000Z');
  });
  it('weekdays fires on Friday itself when still ahead', () => {
    expect(nextRunAtForSchedule({ schedule: { kind: 'weekdays', timezone: 'UTC', time: '09:00' } as never }, { now: new Date('2026-01-02T08:00:00Z') })?.toISOString()).toBe('2026-01-02T09:00:00.000Z');
  });
  it('weekly picks the named weekday only', () => {
    expect(nextRunAtForSchedule({ schedule: { kind: 'weekly', timezone: 'UTC', time: '09:00', weekday: 6 } as never }, { now: new Date('2026-01-02T10:00:00Z') })?.toISOString()).toBe('2026-01-03T09:00:00.000Z');
  });
  it('an unknown kind → null', () => {
    expect(nextRunAtForSchedule({ schedule: { kind: 'monthly' } as never }, { now: new Date('2026-01-02T10:00:00Z') })).toBeNull();
  });
});

// Slice 1b (design §5 item 1): a preset and the equivalent fixed-time cron fire at the same
// instants, across both 2026 transitions, in a west-of-UTC zone and in London.
describe('presets and fixed-time cron agree across DST', () => {
  const fires = (schedule: RoutineSchedule, from: string, count: number): string[] => {
    const out: string[] = [];
    let now = new Date(from);
    for (let index = 0; index < count; index += 1) {
      const next = nextRunAtForSchedule({ schedule }, { now });
      if (!next) break;
      out.push(next.toISOString());
      now = next;
    }
    return out;
  };
  const both = (timezone: string, time: string, expression: string, from: string, count: number) => ({
    preset: fires({ kind: 'daily', time, timezone }, from, count),
    cron: fires({ kind: 'cron', expression, timezone }, from, count),
  });

  it.each([
    // Los Angeles spring (2026-03-08): 01:30 is just before the 02:00 gap, so it is an ordinary day.
    ['America/Los_Angeles', '2026-03-06T00:00:00.000Z', ['2026-03-06T09:30:00.000Z', '2026-03-07T09:30:00.000Z', '2026-03-08T09:30:00.000Z', '2026-03-09T08:30:00.000Z']],
    // Los Angeles fall (2026-11-01): 01:30 happens twice; both fire once, at 01:30 PDT.
    ['America/Los_Angeles', '2026-10-30T12:00:00.000Z', ['2026-10-31T08:30:00.000Z', '2026-11-01T08:30:00.000Z', '2026-11-02T09:30:00.000Z']],
    // London spring (2026-03-29): 01:30 is in the gap; both fire at the transition, 02:00 BST.
    ['Europe/London', '2026-03-27T12:00:00.000Z', ['2026-03-28T01:30:00.000Z', '2026-03-29T01:00:00.000Z', '2026-03-30T00:30:00.000Z']],
    // London fall (2026-10-25): 01:30 happens twice; both fire once, at 01:30 BST.
    ['Europe/London', '2026-10-23T12:00:00.000Z', ['2026-10-24T00:30:00.000Z', '2026-10-25T00:30:00.000Z', '2026-10-26T01:30:00.000Z']],
  ])('daily 01:30 and 30 1 * * * in %s from %s', (timezone, from, expected) => {
    const { preset, cron } = both(timezone, '01:30', '30 1 * * *', from, expected.length);
    expect(preset).toEqual(expected);
    expect(cron).toEqual(expected);
  });

  it('daily 02:30 and 30 2 * * * in the Los Angeles spring gap both fire at 03:00 PDT', () => {
    const expected = ['2026-03-08T10:00:00.000Z', '2026-03-09T09:30:00.000Z'];
    const { preset, cron } = both('America/Los_Angeles', '02:30', '30 2 * * *', '2026-03-07T12:00:00.000Z', 2);
    expect(preset).toEqual(expected);
    expect(cron).toEqual(expected);
  });

  // Regression: the preset walk used to step `now` by 24 hours, so from the last hour before a
  // 23-hour day it skipped that whole local date. A daily 23:30 in New York checked at 23:31 on
  // 2026-03-07 came back as 2026-03-09 23:30 (2026-03-10T03:30Z), and a weekly Sunday 23:30 as the
  // next Sunday; cron walks calendar days and never had the bug.
  it('a daily or weekly preset checked in the last hour before a spring-forward day still fires on that day', () => {
    const now = new Date('2026-03-08T04:31:00.000Z'); // 2026-03-07 23:31 EST
    const timezone = 'America/New_York';
    const at = (schedule: RoutineSchedule) => nextRunAtForSchedule({ schedule }, { now })?.toISOString();
    expect(at({ kind: 'daily', time: '23:30', timezone })).toBe('2026-03-09T03:30:00.000Z');
    expect(at({ kind: 'weekly', time: '23:30', timezone, weekday: 0 })).toBe('2026-03-09T03:30:00.000Z');
    expect(at({ kind: 'cron', expression: '30 23 * * *', timezone })).toBe('2026-03-09T03:30:00.000Z');
  });
});
