import type { RoutineSchedule } from '@jini-ai/core/contracts/site/routines';
import type { SchedulePickerHook } from './Routines.js';

export type PickerSchedule = Exclude<RoutineSchedule, { kind: 'once' | 'cron' }>;
type PickerKind = PickerSchedule['kind'];
type RecurringPicker = (required: {
  value: PickerSchedule;
  onChange: (next: PickerSchedule) => void;
}) => Omit<ReturnType<SchedulePickerHook>, 'setKind'> & { setKind: (kind: PickerKind) => void };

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

export function bindRoutineSchedulePicker(
  { useRecurringSchedulePicker }: { useRecurringSchedulePicker: RecurringPicker },
  _optional: Record<string, never> = {},
): SchedulePickerHook {
  return function useRoutineSchedulePicker({ value, onChange }) {
    const picker = useRecurringSchedulePicker({ value: toPickerSchedule(value), onChange });
    return {
      ...picker,
      setKind(kind) {
        // The underlying picker has no editor for one-time or cron schedules.
        if (isPickerKind(kind)) picker.setKind(kind);
      },
    };
  };
}
