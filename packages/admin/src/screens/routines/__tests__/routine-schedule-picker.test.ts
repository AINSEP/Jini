import { expect, it, vi } from 'vitest';
import { bindRoutineSchedulePicker, isPickerSchedule, toPickerSchedule, type PickerSchedule } from '../routine-schedule-picker.js';

const daily = { kind: 'daily', time: '09:00', timezone: 'Europe/Paris' } as const;
const once = { kind: 'once', at: 1797744000000, timezone: 'Europe/Paris' } as const;

it('preserves supported values and offers a daily editor for one-time and cron values', () => {
  expect(toPickerSchedule(daily)).toBe(daily);
  expect(isPickerSchedule(once)).toBe(false);
  expect(toPickerSchedule(once)).toEqual(daily);
  expect(toPickerSchedule({ kind: 'cron', timezone: 'Europe/Paris', expression: '0 9 * * *' })).toEqual(daily);
});

it('forwards the actual saved schedule and every kind to the injected picker', () => {
  const setKind = vi.fn();
  const picker = {
    setKind, open: true, toggleOpen: vi.fn(), containerRef: { current: null }, state: { ...daily, minute: 0, weekday: 1 as const },
    timezones: ['Europe/Paris'], setMinute: vi.fn(), setTime: vi.fn(), setWeekday: vi.fn(), setTimezone: vi.fn(), commit: vi.fn(),
  };
  const useRecurringSchedulePicker = vi.fn(() => picker);
  const useRoutineSchedulePicker = bindRoutineSchedulePicker({ useRecurringSchedulePicker, allowOnceAndCron: true });
  const onChange = vi.fn();
  const result = useRoutineSchedulePicker({ value: once, onChange });
  expect(useRecurringSchedulePicker).toHaveBeenCalledWith({ value: once, onChange });
  result.setKind('cron');
  result.setKind('once');
  result.setKind('weekly');
  expect(setKind.mock.calls).toEqual([['cron'], ['once'], ['weekly']]);
  expect(onChange).not.toHaveBeenCalled();
});

it('keeps legacy bindings safe for hosts whose picker accepts only recurring values', () => {
  const setKind = vi.fn();
  const useRecurringSchedulePicker = vi.fn(({ value }: { value: PickerSchedule }) => ({
    setKind, open: true, toggleOpen: vi.fn(), containerRef: { current: null }, state: { ...value, time: '09:00', minute: 0, weekday: 1 as const, timezone: 'Europe/Paris' },
    timezones: ['Europe/Paris'], setMinute: vi.fn(), setTime: vi.fn(), setWeekday: vi.fn(), setTimezone: vi.fn(), commit: vi.fn(),
  }));
  const onChange = vi.fn();
  const picker = bindRoutineSchedulePicker({ useRecurringSchedulePicker })({ value: once, onChange });
  expect(useRecurringSchedulePicker).toHaveBeenCalledWith({ value: daily, onChange });
  picker.setKind('cron');
  picker.setKind('weekly');
  expect(setKind.mock.calls).toEqual([['weekly']]);
  expect(onChange).not.toHaveBeenCalled();
});

it('hands on no once or cron setter from a legacy binding, so neither is offered', () => {
  const useRecurringSchedulePicker = () => ({
    setKind: vi.fn(), open: true, toggleOpen: vi.fn(), containerRef: { current: null }, state: { ...daily, minute: 0, weekday: 1 as const },
    timezones: ['Europe/Paris'], setMinute: vi.fn(), setTime: vi.fn(), setWeekday: vi.fn(), setTimezone: vi.fn(), commit: vi.fn(),
    setOnceAt: vi.fn(), setOnceWall: vi.fn(), setCronExpression: vi.fn(),
  });
  const picker = bindRoutineSchedulePicker({ useRecurringSchedulePicker })({ value: once, onChange: vi.fn() });
  expect(picker.setOnceAt).toBeUndefined();
  expect(picker.setOnceWall).toBeUndefined();
  expect(picker.setCronExpression).toBeUndefined();
});
