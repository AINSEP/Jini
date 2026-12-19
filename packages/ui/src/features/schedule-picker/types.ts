/**
 * Types for a routine-schedule value: hourly / daily / weekdays / weekly /
 * once / cron, each carrying only the fields that kind actually needs. The
 * value IS `RoutineSchedule` from `@jini-ai/core/contracts/site/routines`
 * (the reason r6 §1.19 once flagged this editor's schedule type as
 * OD-specific is gone now that the contract is a neutral engine type), so a
 * host's full `RoutineSchedule` round-trips through the picker unchanged.
 */
import type { RoutineSchedule } from '@jini-ai/core/contracts/site/routines';

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type ScheduleKind = RoutineSchedule['kind'];

export type ScheduleValue = RoutineSchedule;

/** A schedule-kind tab: `label` is plain English, used directly as an
 *  `useT()` key by the caller (per this package's i18n convention). */
export interface ScheduleKindOption {
  kind: ScheduleKind;
  label: string;
}

/** A weekday option for the weekday grid: `short`/`long` are plain English,
 *  used directly as `useT()` keys by the caller. */
export interface WeekdayOption {
  value: Weekday;
  short: string;
  long: string;
}

export interface OnceWallDraft {
  date: string;
  time: string;
}

/**
 * Editable working state for the schedule popover: unlike {@link ScheduleValue}
 * (a tagged union carrying only the active kind's fields), this carries every
 * field simultaneously so switching kind tabs doesn't lose whatever the user
 * already entered for another kind (matches the vendored `FormState`
 * schedule fields' behavior, minus everything else `FormState` carried).
 */
export interface ScheduleEditorState {
  kind: ScheduleKind;
  minute: number;
  time: string;
  weekday: Weekday;
  timezone: string;
  /** Epoch ms of the `once` schedule; `null` while the date-time input is empty. */
  onceAt?: number | null;
  onceWall?: OnceWallDraft;
  onceTimezone?: string;
  /** The raw `cron` expression text, exactly as typed. */
  cronExpression?: string;
}

/**
 * The decomposed, translation-ready pieces of a schedule summary. Produced
 * by the pure `decomposeSchedule` (no i18n) so both a plain-string
 * formatter and a structured-JSX renderer can share one source of truth;
 * every string field here is plain English, meant to be passed through
 * `useT()` at the call site (`rules.ts` stays hook-free by design).
 */
export type ScheduleSummaryParts =
  | { kind: 'hourly'; minute: string }
  | { kind: 'timed'; freq: string; time: string; tz: string };
