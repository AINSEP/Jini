import { expect, it } from 'vitest';
import { nextRunAtForSchedule, validateSchedule } from '../schedule.js';
import type { RoutineSchedule } from '../types.js';

const now = new Date('2026-12-19T08:00:00Z');

function cron(expression: string): RoutineSchedule {
  return { kind: 'cron', expression, timezone: 'America/Los_Angeles', dialect: 'extended' };
}

it('calculates seconds-aware slots and matches extended weekday syntax in local time', () => {
  const seconds = cron('45 5 9 * * *');
  expect(() => validateSchedule({ schedule: seconds }, { now })).not.toThrow();
  expect(nextRunAtForSchedule({ schedule: seconds }, { now })?.toISOString()).toBe('2026-12-19T17:05:45.000Z');
  expect(nextRunAtForSchedule({ schedule: cron('0 10 * * MON#2') }, { now })?.toISOString()).toBe('2027-01-11T18:00:00.000Z');
});

it('preserves the five-field default and validates extended expressions', () => {
  const schedule: RoutineSchedule = { kind: 'cron', expression: '45 5 9 * * *', timezone: 'UTC' };
  expect(() => validateSchedule({ schedule }, { now })).toThrow('ROUTINE_CRON_UNSUPPORTED');
  expect(() => validateSchedule({ schedule: cron('60 * * * * *') }, { now })).toThrow('ROUTINE_CRON_INVALID');
  expect(() => validateSchedule({ schedule: cron('0 0 30 FEB *') }, { now })).toThrow('ROUTINE_CRON_NEVER_FIRES');
});

it('matches five-field parser behavior through a fall-back fold and combined day fields', () => {
  const afterFirstFold = new Date('2026-11-01T08:30:00Z');
  expect(nextRunAtForSchedule({ schedule: cron('30 1 * * *') }, { now: afterFirstFold })?.toISOString()).toBe('2026-11-02T09:30:00.000Z');
  expect(nextRunAtForSchedule({ schedule: cron('0 9 2 * MON') }, { now })?.toISOString()).toBe('2026-12-21T17:00:00.000Z');
});
