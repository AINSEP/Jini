import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_WEEKDAYS } from '../constants.js';
import {
  buildScheduleValue,
  isWholeScheduleInstant,
  clampMinute,
  decomposeSchedule,
  defaultScheduleEditorState,
  describeScheduleSummary,
  formatTime12h,
  onceScheduleLabel,
  scheduleEditorStateFromValue,
  showsTimeFields,
  showsWeekdayGrid,
} from '../rules.js';
import type { ScheduleEditorState, ScheduleValue } from '../types.js';

describe('clampMinute', () => {
  it('rounds and clamps into 0-59', () => {
    expect(clampMinute({ value: 30.6 })).toBe(31);
    expect(clampMinute({ value: -5 })).toBe(0);
    expect(clampMinute({ value: 100 })).toBe(59);
    expect(clampMinute({ value: 0 })).toBe(0);
    expect(clampMinute({ value: 59 })).toBe(59);
  });

  it('treats non-finite input as 0', () => {
    expect(clampMinute({ value: NaN })).toBe(0);
    expect(clampMinute({ value: Infinity })).toBe(0);
    expect(clampMinute({ value: -Infinity })).toBe(0);
  });
});

describe('formatTime12h', () => {
  it('formats midnight, noon, morning, and evening correctly', () => {
    expect(formatTime12h({ time: '00:00' })).toBe('12:00 AM');
    expect(formatTime12h({ time: '12:00' })).toBe('12:00 PM');
    expect(formatTime12h({ time: '09:05' })).toBe('9:05 AM');
    expect(formatTime12h({ time: '23:45' })).toBe('11:45 PM');
    expect(formatTime12h({ time: '13:30' })).toBe('1:30 PM');
  });

  it('returns the input unchanged when it does not match HH:MM', () => {
    expect(formatTime12h({ time: 'not-a-time' })).toBe('not-a-time');
    expect(formatTime12h({ time: '9:00' })).toBe('9:00');
  });
});

describe('decomposeSchedule', () => {
  it('decomposes an hourly schedule', () => {
    expect(decomposeSchedule({ schedule: { kind: 'hourly', minute: 5 } })).toEqual({ kind: 'hourly', minute: '05' });
    expect(decomposeSchedule({ schedule: { kind: 'hourly', minute: 45 } })).toEqual({ kind: 'hourly', minute: '45' });
  });

  it('decomposes a daily schedule', () => {
    expect(decomposeSchedule({ schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' } })).toEqual({
      kind: 'timed',
      freq: 'Daily',
      time: '9:00 AM',
      tz: 'UTC',
    });
  });

  it('decomposes a weekdays schedule', () => {
    expect(decomposeSchedule({ schedule: { kind: 'weekdays', time: '17:30', timezone: 'UTC' } })).toEqual({
      kind: 'timed',
      freq: 'Weekdays',
      time: '5:30 PM',
      tz: 'UTC',
    });
  });

  it('decomposes a weekly schedule using the matching weekday long name', () => {
    expect(decomposeSchedule({ schedule: { kind: 'weekly', weekday: 3, time: '10:00', timezone: 'UTC' } })).toEqual({
      kind: 'timed',
      freq: 'Wednesday',
      time: '10:00 AM',
      tz: 'UTC',
    });
  });

  it('falls back to the first weekday label when a custom weekdays list omits the target weekday', () => {
    const customWeekdays = [{ value: 1 as const, short: 'Mon', long: 'Monday' }];
    expect(decomposeSchedule({ schedule: { kind: 'weekly', weekday: 3, time: '10:00', timezone: 'UTC' } }, { weekdays: customWeekdays })).toEqual({
      kind: 'timed',
      freq: 'Monday',
      time: '10:00 AM',
      tz: 'UTC',
    });
  });

  it('falls back to Sunday when given an empty weekdays list', () => {
    expect(decomposeSchedule({ schedule: { kind: 'weekly', weekday: 3, time: '10:00', timezone: 'UTC' } }, { weekdays: [] })).toEqual({
      kind: 'timed',
      freq: 'Sunday',
      time: '10:00 AM',
      tz: 'UTC',
    });
  });

  it('defaults to DEFAULT_WEEKDAYS when no weekdays list is passed', () => {
    expect(decomposeSchedule({ schedule: { kind: 'weekly', weekday: 6, time: '08:00', timezone: 'UTC' } })).toEqual({
      kind: 'timed',
      freq: DEFAULT_WEEKDAYS[6]?.long,
      time: '8:00 AM',
      tz: 'UTC',
    });
  });
});

describe('describeScheduleSummary', () => {
  it('formats an hourly summary', () => {
    expect(describeScheduleSummary({ schedule: { kind: 'hourly', minute: 5 } })).toBe('Hourly at :05');
  });

  it('formats a timed summary', () => {
    expect(describeScheduleSummary({ schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' } })).toBe('Daily at 9:00 AM · UTC');
  });
});

describe('defaultScheduleEditorState', () => {
  it('returns a daily 09:00 schedule in the given timezone', () => {
    expect(defaultScheduleEditorState({ timezone: 'Asia/Tokyo' })).toEqual({
      kind: 'daily',
      minute: 0,
      time: '09:00',
      weekday: 1,
      timezone: 'Asia/Tokyo',
    });
  });
});

describe('scheduleEditorStateFromValue', () => {
  const base: ScheduleEditorState = defaultScheduleEditorState({ timezone: 'UTC' });

  it('merges an hourly value onto the base state', () => {
    const value: ScheduleValue = { kind: 'hourly', minute: 15 };
    expect(scheduleEditorStateFromValue({ value, base })).toEqual({ ...base, kind: 'hourly', minute: 15 });
  });

  it('merges a weekly value onto the base state', () => {
    const value: ScheduleValue = { kind: 'weekly', weekday: 5, time: '14:00', timezone: 'Europe/Berlin' };
    expect(scheduleEditorStateFromValue({ value, base })).toEqual({
      ...base,
      kind: 'weekly',
      weekday: 5,
      time: '14:00',
      timezone: 'Europe/Berlin',
    });
  });

  it('merges a daily/weekdays value onto the base state, preserving the untouched weekday field', () => {
    const value: ScheduleValue = { kind: 'weekdays', time: '08:30', timezone: 'Europe/Berlin' };
    const result = scheduleEditorStateFromValue({ value, base });
    expect(result).toEqual({ ...base, kind: 'weekdays', time: '08:30', timezone: 'Europe/Berlin' });
    expect(result.weekday).toBe(base.weekday);
  });
});

describe('isWholeScheduleInstant', () => {
  it('accepts safe integers and rejects missing or fractional editor values', () => {
    expect(isWholeScheduleInstant(0)).toBe(true);
    expect(isWholeScheduleInstant(Number.MAX_SAFE_INTEGER)).toBe(true);
    for (const at of [null, undefined, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(isWholeScheduleInstant(at)).toBe(false);
    }
  });
});

describe('buildScheduleValue', () => {
  it('projects an hourly state', () => {
    const state: ScheduleEditorState = { kind: 'hourly', minute: 40, time: '09:00', weekday: 1, timezone: 'UTC' };
    expect(buildScheduleValue(state)).toEqual({ kind: 'hourly', minute: 40 });
  });

  it('projects a weekly state', () => {
    const state: ScheduleEditorState = { kind: 'weekly', minute: 0, time: '11:00', weekday: 4, timezone: 'UTC' };
    expect(buildScheduleValue(state)).toEqual({ kind: 'weekly', weekday: 4, time: '11:00', timezone: 'UTC' });
  });

  it('projects a daily state', () => {
    const state: ScheduleEditorState = { kind: 'daily', minute: 0, time: '11:00', weekday: 4, timezone: 'UTC' };
    expect(buildScheduleValue(state)).toEqual({ kind: 'daily', time: '11:00', timezone: 'UTC' });
  });

  it('projects a weekdays state', () => {
    const state: ScheduleEditorState = { kind: 'weekdays', minute: 0, time: '11:00', weekday: 4, timezone: 'UTC' };
    expect(buildScheduleValue(state)).toEqual({ kind: 'weekdays', time: '11:00', timezone: 'UTC' });
  });
});

describe('showsWeekdayGrid / showsTimeFields', () => {
  it('only weekly shows the weekday grid', () => {
    expect(showsWeekdayGrid({ kind: 'weekly' })).toBe(true);
    expect(showsWeekdayGrid({ kind: 'daily' })).toBe(false);
    expect(showsWeekdayGrid({ kind: 'weekdays' })).toBe(false);
    expect(showsWeekdayGrid({ kind: 'hourly' })).toBe(false);
  });

  it('every kind except hourly shows time fields', () => {
    expect(showsTimeFields({ kind: 'hourly' })).toBe(false);
    expect(showsTimeFields({ kind: 'daily' })).toBe(true);
    expect(showsTimeFields({ kind: 'weekdays' })).toBe(true);
    expect(showsTimeFields({ kind: 'weekly' })).toBe(true);
  });
});

describe('once and cron schedule values', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T00:00:00Z'));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const base: ScheduleEditorState = defaultScheduleEditorState({ timezone: 'UTC' });
  const onceValue: ScheduleValue = { kind: 'once', at: Date.parse('2026-01-15T14:30:00Z'), timezone: 'America/New_York' };
  const cronValue: ScheduleValue = { kind: 'cron', expression: '30 9 * * MON-FRI', timezone: 'Europe/Berlin' };

  it('decomposes a once schedule with a date-time label in its timezone', () => {
    expect(decomposeSchedule({ schedule: onceValue })).toEqual({
      kind: 'timed',
      freq: 'Once',
      time: 'Jan 15, 9:30 AM',
      tz: 'America/New_York',
    });
  });

  it('falls back to the ISO instant for a once schedule with an unknown timezone', () => {
    expect(decomposeSchedule({ schedule: { kind: 'once', at: onceValue.at, timezone: 'Mars/Base' } as ScheduleValue }).kind).toBe('timed');
    expect(onceScheduleLabel({ at: onceValue.at, timezone: 'Mars/Base' })).toBe(new Date(onceValue.at).toISOString());
  });

  it('decomposes a cron schedule with the expression as its detail', () => {
    expect(decomposeSchedule({ schedule: cronValue })).toEqual({
      kind: 'timed',
      freq: 'Cron',
      time: '30 9 * * MON-FRI',
      tz: 'Europe/Berlin',
    });
  });

  it('summarises once and cron values', () => {
    expect(describeScheduleSummary({ schedule: onceValue })).toBe('Once at Jan 15, 9:30 AM · America/New_York');
    expect(describeScheduleSummary({ schedule: cronValue })).toBe('Cron at 30 9 * * MON-FRI · Europe/Berlin');
  });

  it('merges once and cron values onto the base state', () => {
    expect(scheduleEditorStateFromValue({ value: onceValue, base })).toEqual({ ...base, kind: 'once', onceAt: onceValue.at, timezone: 'America/New_York' });
    expect(scheduleEditorStateFromValue({ value: cronValue, base })).toEqual({ ...base, kind: 'cron', cronExpression: '30 9 * * MON-FRI', timezone: 'Europe/Berlin' });
  });

  it('round-trips once and cron values unchanged', () => {
    for (const value of [onceValue, cronValue]) {
      expect(buildScheduleValue(scheduleEditorStateFromValue({ value, base }))).toEqual(value);
    }
  });

  it('requires a representable instant strictly after the commit time', () => {
    const state = { ...base, kind: 'once' as const };
    for (const onceAt of [Date.now() - 1, Date.now(), NaN, Infinity, Date.now() + 1.5, 8_640_000_000_000_001]) {
      expect(buildScheduleValue({ ...state, onceAt })).toBeNull();
    }
    const at = Date.now() + 1;
    expect(buildScheduleValue({ ...state, onceAt: at })).toEqual({ kind: 'once', at, timezone: state.timezone });
  });

  it('projects once and cron states when their input is usable', () => {
    expect(buildScheduleValue({ ...base, kind: 'once', onceAt: onceValue.at, timezone: 'UTC' })).toEqual({ kind: 'once', at: onceValue.at, timezone: 'UTC' });
    expect(buildScheduleValue({ ...base, kind: 'cron', cronExpression: '*/15 * * * *', timezone: 'UTC' })).toEqual({ kind: 'cron', expression: '*/15 * * * *', timezone: 'UTC' });
  });

  it('projects no value while the once date-time is empty or the cron expression is invalid', () => {
    expect(buildScheduleValue({ ...base, kind: 'once', onceAt: null })).toBeNull();
    expect(buildScheduleValue({ ...base, kind: 'once' })).toBeNull();
    expect(buildScheduleValue({ ...base, kind: 'cron', cronExpression: '' })).toBeNull();
    expect(buildScheduleValue({ ...base, kind: 'cron' })).toBeNull();
    expect(buildScheduleValue({ ...base, kind: 'cron', cronExpression: '61 * * * *' })).toBeNull();
  });

  it('shows the time row for once and cron', () => {
    expect(showsTimeFields({ kind: 'once' })).toBe(true);
    expect(showsTimeFields({ kind: 'cron' })).toBe(true);
    expect(showsWeekdayGrid({ kind: 'once' })).toBe(false);
    expect(showsWeekdayGrid({ kind: 'cron' })).toBe(false);
  });
});
