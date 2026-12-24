import type { RoutineSchedule } from '@jini-ai/core/contracts/site/routines';
import type { SchedulePickerHook } from './Routines.js';

export type PickerSchedule = Exclude<RoutineSchedule, { kind: 'once' | 'cron' }>;
type PickerKind = PickerSchedule['kind'];
export function isPickerKind(kind: RoutineSchedule['kind']): kind is PickerKind {
  return kind !== 'once' && kind !== 'cron';
}

export function isPickerSchedule(schedule: RoutineSchedule): schedule is PickerSchedule {
  return isPickerKind(schedule.kind);
}

export function toPickerSchedule(schedule: RoutineSchedule): PickerSchedule {
  // The recurring picker can stage a replacement while the stored one-time or cron value remains intact.
  return isPickerSchedule(schedule) ? schedule : { kind: 'daily', time: '09:00', timezone: schedule.timezone };
}

type RecurringPicker = (required: {
  value: PickerSchedule;
  onChange: (next: PickerSchedule) => void;
}) => Omit<ReturnType<SchedulePickerHook>, 'setKind'> & { setKind: (kind: PickerKind) => void };

/** Opt in when the injected picker can edit one-time and cron schedules itself. */
export function bindRoutineSchedulePicker(
  required: { useRecurringSchedulePicker: SchedulePickerHook; allowOnceAndCron: true }
    | { useRecurringSchedulePicker: RecurringPicker | SchedulePickerHook; allowOnceAndCron?: false },
  _optional: Record<string, never> = {},
): SchedulePickerHook {
  if (required.allowOnceAndCron) return required.useRecurringSchedulePicker;
  const { useRecurringSchedulePicker } = required;
  return function useRoutineSchedulePicker({ value, onChange }) {
    // Legacy pickers accept only their recurring input shape. The form keeps the saved schedule.
    const picker = useRecurringSchedulePicker({ value: toPickerSchedule(value), onChange });
    // This binding edits neither once nor cron; without their setters the picker offers no tab for them.
    const { setOnceAt: _setOnceAt, setOnceWall: _setOnceWall, setCronExpression: _setCron, ...recurring } = picker;
    return {
      ...recurring,
      setKind(kind) {
        // The underlying picker has no editor for one-time or cron schedules.
        if (isPickerKind(kind)) picker.setKind(kind);
      },
    };
  };
}
