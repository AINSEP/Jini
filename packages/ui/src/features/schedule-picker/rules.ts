/**
 * Pure schedule-editor logic — no React, no i18n hook. Every English label
 * this module returns (e.g. `'Hourly'`, `'Daily'`, weekday long names) is
 * meant to be passed through the caller's `useT()` as a key, per this
 * package's i18n convention (`rules.ts` stays hook-free by design; the
 * React layer wraps the return value).
 */
import {
  isValidOnceInstant, isValidTimezone, MAX_RAW_CRON_EXPRESSION_LENGTH, RoutineScheduleError, validateFutureOnceInstant,
  validateOnceInstant, validateRoutineTimezone,
} from '@jini-ai/core/routine-schedule';
import { dateTimeLocalToInstant, dateTimeLocalValue } from '../../utils/timezone.js';
import { DEFAULT_WEEKDAYS } from './constants.js';
import { CronExpressionError, parseCronExpression } from './cron.js';
import type { OnceWallDraft, ScheduleEditorState, ScheduleKind, ScheduleSummaryParts, ScheduleValue, Weekday, WeekdayOption } from './types.js';

/** Clamp a candidate "minute of the hour" to a valid integer 0-59. Non-finite
 *  input (e.g. `NaN` from an emptied number input) clamps to 0. */
export function clampMinute({ value }: { value: number }, _optional: Record<string, never> = {}): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(59, Math.round(value)));
}

/** Format a `'HH:MM'` 24h time string as 12h with an AM/PM suffix
 *  (`'09:00'` -> `'9:00 AM'`). Returns the input unchanged if it doesn't
 *  match the expected shape. */
export function formatTime12h({ time }: { time: string }, _optional: Record<string, never> = {}): string {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) return time;
  const h = Number(m[1]);
  const mm = m[2];
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${hour}:${mm} ${suffix}`;
}

function weekdayLongName(weekday: Weekday, weekdays: WeekdayOption[]): string {
  return weekdays.find((w) => w.value === weekday)?.long ?? weekdays[0]?.long ?? 'Sunday';
}

/**
 * Plain-English date-and-time label for a `once` instant, shown on the
 * trigger pill: `'Jan 5, 9:00 AM'` in the schedule's own timezone. Falls back
 * to the ISO instant when the timezone is one Intl does not know.
 */
export function onceScheduleLabel({ at, timezone }: { at: number; timezone: string }, _optional: Record<string, never> = {}): string {
  // Invalid stored instants need a readable trigger so the editor can still be opened.
  if (!isValidOnceInstant(at)) return 'Invalid once date and time';
  if (!isValidTimezone({ tz: timezone })) return new Date(at).toISOString();
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(at));
}

/**
 * Decompose a {@link ScheduleValue} into display-ready, still-untranslated
 * parts — single source of truth shared by {@link describeScheduleSummary}
 * (a plain string) and the React layer's structured pill-segment renderer,
 * so a change to time/weekday formatting only needs to happen here.
 */
export function decomposeSchedule(
  { schedule }: { schedule: ScheduleValue },
  { weekdays = DEFAULT_WEEKDAYS }: { weekdays?: WeekdayOption[] | undefined } = {},
): ScheduleSummaryParts {
  if (schedule.kind === 'hourly') {
    return { kind: 'hourly', minute: String(schedule.minute).padStart(2, '0') };
  }
  if (schedule.kind === 'once') {
    return { kind: 'timed', freq: 'Once', time: onceScheduleLabel({ at: schedule.at, timezone: schedule.timezone }), tz: schedule.timezone };
  }
  if (schedule.kind === 'cron') {
    return { kind: 'timed', freq: 'Cron', time: schedule.expression, tz: schedule.timezone };
  }
  let freq: string;
  if (schedule.kind === 'daily') freq = 'Daily';
  else if (schedule.kind === 'weekdays') freq = 'Weekdays';
  else freq = weekdayLongName(schedule.weekday, weekdays);
  return { kind: 'timed', freq, time: formatTime12h({ time: schedule.time }), tz: schedule.timezone };
}

/** Plain-English one-line summary, e.g. `'Hourly at :05'` or
 *  `'Daily at 9:00 AM · America/Los_Angeles'`. Useful as a default
 *  `aria-label`/title when a host hasn't wired translated copy. Callers
 *  wanting translated output should decompose+translate the parts
 *  themselves instead (see `useRecurringSchedulePicker`). */
export function describeScheduleSummary({ schedule }: { schedule: ScheduleValue }, { weekdays = DEFAULT_WEEKDAYS }: { weekdays?: WeekdayOption[] | undefined } = {}): string {
  const parts = decomposeSchedule({ schedule }, { weekdays });
  if (parts.kind === 'hourly') return `Hourly at :${parts.minute}`;
  return `${parts.freq} at ${parts.time} · ${parts.tz}`;
}

/** A fresh editor state defaulting to a daily 09:00 schedule in the given
 *  timezone (typically the caller's `detectLocalTimezone()`). */
export function defaultScheduleEditorState({ timezone }: { timezone: string }, _optional: Record<string, never> = {}): ScheduleEditorState {
  return {
    kind: 'daily',
    minute: 0,
    time: '09:00',
    weekday: 1,
    timezone,
  };
}

/**
 * Merge a {@link ScheduleValue} onto a base editor state: only the fields
 * the value's kind actually carries are overwritten, so switching kinds in
 * the UI afterward still has sensible values for the untouched fields
 * (mirrors the vendored `formFromRoutine`'s partial-application behavior).
 */
export function scheduleEditorStateFromValue(
  { value, base }: { value: ScheduleValue; base: ScheduleEditorState },
  _optional: Record<string, never> = {},
): ScheduleEditorState {
  if (value.kind === 'hourly') {
    return { ...base, kind: 'hourly', minute: value.minute };
  }
  if (value.kind === 'weekly') {
    return { ...base, kind: 'weekly', weekday: value.weekday, time: value.time, timezone: value.timezone };
  }
  if (value.kind === 'once') {
    // A committed once value supersedes its previous wall draft and zone override.
    const { onceWall: _onceWall, onceTimezone: _onceTimezone, ...rest } = base;
    return { ...rest, kind: 'once', onceAt: value.at, timezone: value.timezone };
  }
  if (value.kind === 'cron') {
    return { ...base, kind: 'cron', cronExpression: boundedCronDraft(value.expression), timezone: value.timezone };
  }
  return { ...base, kind: value.kind, time: value.time, timezone: value.timezone };
}

export { isWholeScheduleInstant } from '@jini-ai/core/routine-schedule';

export function boundedCronDraft(expression: string): string {
  // Retain one extra character so an out-of-bounds draft still receives a validation error.
  return expression.slice(0, MAX_RAW_CRON_EXPRESSION_LENGTH + 1);
}

export function onceEditorTimezone(state: ScheduleEditorState): string {
  return state.onceTimezone ?? state.timezone;
}

/**
 * The `once` row: a date and a time input, both read as wall time in the
 * chosen timezone, plus that timezone. The instant stays the source of truth,
 * so an untouched value round-trips exactly even below minute precision.
 * Once edited, the wall draft preserves the entered text.
 */
export function onceWallFromState(state: ScheduleEditorState): OnceWallDraft {
  if (state.onceWall) return state.onceWall;
  if (!isValidOnceInstant(state.onceAt)) return { date: '', time: state.time };
  const timezone = onceEditorTimezone(state);
  // Use UTC to display a recoverable instant when its saved zone is unavailable.
  const local = dateTimeLocalValue({ timezone: isValidTimezone({ tz: timezone }) ? timezone : 'UTC', at: state.onceAt });
  const [date = '', time = ''] = local.split('T');
  return { date, time };
}

export function onceInstantFromWall({ date, time }: OnceWallDraft, timezone: string): number | null {
  // Keep incomplete drafts and edits in unknown zones without attempting conversion.
  if (!date || !time || !isValidTimezone({ tz: timezone })) return null;
  return dateTimeLocalToInstant({ timezone, value: `${date}T${time}` });
}

export function checkedOnceSchedule(state: ScheduleEditorState, now: Date): Extract<ScheduleValue, { kind: 'once' }> {
  const timezone = onceEditorTimezone(state);
  validateRoutineTimezone(timezone);
  const at = state.onceAt;
  if (at == null) {
    const wall = onceWallFromState(state);
    if (!wall.date || !wall.time) {
      throw new RoutineScheduleError({ code: 'ROUTINE_ONCE_INCOMPLETE', detail: 'Enter a date and time for the once schedule' });
    }
    throw new RoutineScheduleError({ code: 'ROUTINE_ONCE_INVALID', detail: 'Enter a valid calendar date and time for the once schedule' });
  }
  // Check the editor input before comparing it with the clock.
  validateOnceInstant(at);
  validateFutureOnceInstant(at, now);
  return { kind: 'once', at, timezone };
}

export function scheduleInputError(error: unknown): string {
  if (error instanceof RoutineScheduleError || error instanceof CronExpressionError) return error.message;
  throw error;
}

/** Validate exactly the fields of the selected kind, using the clock supplied for this submission. */
export function checkedScheduleValue(state: ScheduleEditorState, now: Date): ScheduleValue {
  if (state.kind === 'hourly') return { kind: 'hourly', minute: state.minute };
  if (state.kind === 'weekly') {
    return { kind: 'weekly', weekday: state.weekday, time: state.time, timezone: state.timezone };
  }
  if (state.kind === 'once') return checkedOnceSchedule(state, now);
  if (state.kind === 'cron') {
    const { expression } = parseCronExpression(state.cronExpression ?? '');
    validateRoutineTimezone(state.timezone);
    return { kind: 'cron', expression, timezone: state.timezone };
  }
  return { kind: state.kind, time: state.time, timezone: state.timezone };
}

/** Project an editor state down to the tagged-union `ScheduleValue` its
 *  active `kind` actually needs, or `null` when that kind's input is not
 *  usable yet (a `once` with no date-time, a `cron` whose expression does
 *  not parse) so a caller never emits an invalid schedule. */
export function buildScheduleValue(state: ScheduleEditorState): ScheduleValue | null {
  try {
    return checkedScheduleValue(state, new Date(Date.now()));
  } catch (error) {
    scheduleInputError(error);
    return null;
  }
}

/** Is `kind` one that shows the weekday grid? Only `'weekly'` does. */
export function showsWeekdayGrid({ kind }: { kind: ScheduleKind }, _optional: Record<string, never> = {}): boolean {
  return kind === 'weekly';
}

/** Is `kind` one that shows the time+timezone fields (as opposed to the
 *  hourly minute field)? Every kind except `'hourly'`. */
export function showsTimeFields({ kind }: { kind: ScheduleKind }, _optional: Record<string, never> = {}): boolean {
  return kind !== 'hourly';
}
