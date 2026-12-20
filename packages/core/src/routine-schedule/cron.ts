/**
 * @file Five-field cron for routines (`minute hour day-of-month month day-of-week`), read as wall
 * time in an IANA time zone. No library: the parser started from the calendar agent plugin's
 * `lib/recurrence-rule.mjs` and the time-zone math is {@link ./timezone.js}, the same helpers the
 * preset schedule kinds use.
 *
 * Supported: `*`, numbers, lists, ranges, steps (`*\/15`, `7-11/2`, and `5/10` meaning `5-59/10`),
 * month names `JAN`-`DEC` and day names `SUN`-`SAT` in any case (also inside ranges and lists),
 * `7` as Sunday, and `L` (last day of the month) in day-of-month. Anything else Quartz or croner
 * accept (`W`, `#`, `?`, `5L`, `@daily` macros, a 6th seconds field) is refused by name with
 * `ROUTINE_CRON_UNSUPPORTED` rather than silently read some other way.
 *
 * Day matching follows croner, which the DoItForMe scheduler this ports from used: when both day
 * fields are restricted (neither is exactly `*`) a day matches either one; otherwise both must
 * match. Vixie cron treats a field starting with `*` (such as `*\/2`) as unrestricted; croner, and
 * so this module, does not.
 *
 * DST, also matching croner:
 * - a fixed time (one minute value and one hour value) inside a spring-forward gap fires once, at
 *   the first valid instant after the gap (the transition itself);
 * - a fixed time inside a fall-back fold fires once, at its first occurrence;
 * - any other expression follows real elapsed time: its times inside a gap do not exist and are
 *   skipped, and its times inside a fold fire in both occurrences.
 */
import { RoutineScheduleError } from './routine-errors.js';
import { validateRoutineTimezone } from './validation.js';
import { partsInTimezone, tzOffsetMinutes, tzTransitionInstant, tzWallToUtcCandidates } from './timezone.js';

/** A parsed cron expression. Build one with {@link parseCron}; the sets hold the values each field allows. */
export interface CronRule {
  /** The expression as given, trimmed. */
  readonly expression: string;
  /** Allowed minutes, ascending. */
  readonly minutes: readonly number[];
  /** Allowed hours, ascending. */
  readonly hours: readonly number[];
  readonly daysOfMonth: ReadonlySet<number>;
  /** `L` in day-of-month: the last day of each month also matches. */
  readonly lastDayOfMonth: boolean;
  readonly months: ReadonlySet<number>;
  /** 0 (Sunday) to 6 (Saturday); a `7` in the expression is stored as 0. */
  readonly daysOfWeek: ReadonlySet<number>;
  /** Day-of-month is anything but exactly `*`. */
  readonly dayOfMonthRestricted: boolean;
  /** Day-of-week is anything but exactly `*`. */
  readonly dayOfWeekRestricted: boolean;
  /** Exactly one minute value and one hour value: the DST gap and fold rules above treat it as a fixed time. */
  readonly fixedTime: boolean;
}

/**
 * How many local days {@link nextCronRunAt} walks before giving up: eight years. The longest real
 * wait is a 29 February rule across a skipped century leap year (2096-02-29 to 2104-02-29, 2,922
 * days), and croner finds that one too.
 */
export const CRON_SEARCH_DAYS = 8 * 366;

/** Maximum length of the raw expression, including surrounding whitespace. */
export const MAX_RAW_CRON_EXPRESSION_LENGTH = 1024;
const MAX_EXPRESSION_LENGTH = 256;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SUPPORTED_SYNTAX = 'use a 5-field expression with *, lists, ranges, steps, month and day names, and L in day-of-month';
const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
/** The most days each month can have; February counts its leap day, so `0 0 29 2 *` is a real (if rare) date. */
const MONTH_MAX_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

type FieldName = 'minute' | 'hour' | 'day-of-month' | 'month' | 'day-of-week';

interface FieldSpec {
  readonly name: FieldName;
  readonly min: number;
  readonly max: number;
  /** Names for the values `nameBase`, `nameBase + 1`, ... */
  readonly names?: readonly string[];
  readonly nameBase?: number;
}

const FIELDS: readonly FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day-of-month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 },
  { name: 'day-of-week', min: 0, max: 7, names: DAY_NAMES, nameBase: 0 },
];

function invalid(detail: string): never {
  throw new RoutineScheduleError({ code: 'ROUTINE_CRON_INVALID', detail });
}

function unsupported(subject: string, expression: string): never {
  throw new RoutineScheduleError({ code: 'ROUTINE_CRON_UNSUPPORTED', detail: `${subject} in "${expression}" is not supported; ${SUPPORTED_SYNTAX}` });
}

interface ParsedField {
  readonly values: Set<number>;
  readonly lastDay: boolean;
}

/** Refuses an unsupported or unrecognized word: `W`, `LW` and any other use of `L` (`L-2`, `5L`) are unsupported; other words are typos. */
function refuseLetters({ item, upper, spec, expression }: { item: string; upper: string; spec: FieldSpec; expression: string }): void {
  const word = /[A-Z]+/.exec(upper)?.[0];
  if (word === undefined) return;
  if (word === 'W' || word === 'LW') unsupported(`"${word}"`, expression);
  if (word === 'L') unsupported(`"${item}"`, expression);
  invalid(`cron field "${spec.name}" has "${item}", which is not a number${spec.names ? ` or a ${spec.name === 'month' ? 'month' : 'day'} name` : ''}, in "${expression}"`);
}

function checkInRange({ text, spec, expression }: { text: string; spec: FieldSpec; expression: string }): number {
  const value = Number(text);
  if (value < spec.min || value > spec.max) invalid(`cron field "${spec.name}" has "${text}", outside ${spec.min}-${spec.max}, in "${expression}"`);
  return value;
}

const ITEM_PATTERN = /^(\*|\d+|[A-Z]+)(?:-(\d+|[A-Z]+))?(?:\/(\d+))?$/;

/** Splits one list item into its start, end and step texts, refusing a shape cron does not have (`*-5`, `1-2-3`). */
function matchItem({ item, upper, spec, expression }: { item: string; upper: string; spec: FieldSpec; expression: string }): RegExpExecArray {
  const match = ITEM_PATTERN.exec(upper);
  if (!match || (match[1] === '*' && match[2] !== undefined)) {
    // A recognized field name is still invalid in the numeric step position.
    const step = upper.split('/')[1];
    if (step !== undefined && spec.names?.includes(step)) {
      invalid(`cron field "${spec.name}" has "${item}", whose step must be a number, in "${expression}"`);
    }
    // Keep the dialect-specific diagnostics for unsupported tokens in malformed items.
    refuseLetters({ item, upper, spec, expression });
    invalid(`cron field "${spec.name}" has "${item}", which is not a valid value, in "${expression}"`);
  }
  return match;
}

function operandValue({ text, item, spec, expression }: { text: string; item: string; spec: FieldSpec; expression: string }): number {
  const index = spec.names?.indexOf(text) ?? -1;
  if (index >= 0) return index + (spec.nameBase ?? 0);
  refuseLetters({ item, upper: text, spec, expression });
  return checkInRange({ text, spec, expression });
}

/** Where an item's range ends: `*` spans the field (a day-of-week `*` stops at 6, so Sunday is not counted twice), `5/10` runs to the field's end. */
function itemEnd({ item, startText, endText, stepText, start, spec, expression }: {
  item: string; startText: string; endText: string | undefined; stepText: string | undefined; start: number; spec: FieldSpec; expression: string;
}): number {
  if (startText === '*') return spec.name === 'day-of-week' ? 6 : spec.max;
  if (endText === undefined) return stepText === undefined ? start : spec.max;
  const end = operandValue({ text: endText, item, spec, expression });
  // Sunday closes a descending weekday range at 7. A Sunday start and end stays at 0.
  return spec.name === 'day-of-week' && endText === 'SUN' && start > end ? 7 : end;
}

/** Adds one list item (`*`, `5`, `1-5`, `*\/15`, `7-11/2`, `5/10`) to `values`. */
function addItem({ item, upper, spec, expression, values }: { item: string; upper: string; spec: FieldSpec; expression: string; values: Set<number> }): void {
  const [, startText, endText, stepText] = matchItem({ item, upper, spec, expression });
  const step = stepText === undefined ? 1 : Number(stepText);
  if (step < 1) invalid(`cron field "${spec.name}" has "${item}", whose step must be at least 1, in "${expression}"`);
  const start = startText === '*' ? spec.min : operandValue({ text: startText!, item, spec, expression });
  const end = itemEnd({ item, startText: startText!, endText, stepText, start, spec, expression });
  if (start > end) invalid(`cron field "${spec.name}" has "${item}", a range that starts after it ends, in "${expression}"`);
  for (let value = start; value <= end; value += step) values.add(spec.name === 'day-of-week' ? value % 7 : value);
}

/** Refuses an empty list item and the Quartz tokens `#` and `?`, before any other reading of the item. */
function refuseEmptyOrQuartz({ item, spec, expression }: { item: string; spec: FieldSpec; expression: string }): void {
  if (item === '') invalid(`cron field "${spec.name}" has an empty list item in "${expression}"`);
  const token = ['#', '?'].find((candidate) => item.includes(candidate));
  if (token !== undefined) unsupported(`"${token}"`, expression);
}

function parseField({ text, spec, expression }: { text: string; spec: FieldSpec; expression: string }): ParsedField {
  const values = new Set<number>();
  let lastDay = false;
  for (const item of text.split(',')) {
    refuseEmptyOrQuartz({ item, spec, expression });
    const upper = item.toUpperCase();
    if (spec.name === 'day-of-month' && upper === 'L') { lastDay = true; continue; }
    addItem({ item, upper, spec, expression, values });
  }
  return { values, lastDay };
}

function sorted(values: Set<number>): number[] {
  return [...values].sort((a, b) => a - b);
}

/** With day-of-week `*`, a day-of-month list no allowed month can reach (`0 0 30 2 *`) can never fire. */
function refuseImpossibleDate(rule: CronRule): void {
  if (!rule.dayOfMonthRestricted || rule.dayOfWeekRestricted || rule.lastDayOfMonth) return;
  const reachable = [...rule.months].some((month) => [...rule.daysOfMonth].some((day) => day <= MONTH_MAX_DAYS[month - 1]!));
  if (!reachable) throw new RoutineScheduleError({ code: 'ROUTINE_CRON_NEVER_FIRES', detail: `"${rule.expression}" never matches a real date` });
}

function normalizeCronExpression(expression: string): string {
  if (typeof expression !== 'string') invalid('a cron expression must be a non-empty string');
  // Raw and trimmed expressions have separate limits so callers can allow surrounding whitespace.
  if (expression.length > MAX_RAW_CRON_EXPRESSION_LENGTH) {
    invalid(`a raw cron expression must be at most ${MAX_RAW_CRON_EXPRESSION_LENGTH} characters; this one has ${expression.length}`);
  }
  const trimmed = expression.trim();
  if (trimmed === '') invalid('a cron expression must be a non-empty string');
  if (trimmed.length > MAX_EXPRESSION_LENGTH) invalid(`a cron expression must be at most ${MAX_EXPRESSION_LENGTH} characters; this one has ${trimmed.length}`);
  return trimmed;
}

/**
 * Parses a 5-field cron expression. Throws {@link RoutineScheduleError} with
 * `ROUTINE_CRON_INVALID` (malformed or out of range), `ROUTINE_CRON_UNSUPPORTED` (valid in some
 * other cron dialect, not here) or `ROUTINE_CRON_NEVER_FIRES` (no real date matches).
 */
export function parseCron(expression: string): CronRule {
  const trimmed = normalizeCronExpression(expression);
  if (trimmed.startsWith('@')) unsupported(`"${trimmed.split(/\s+/)[0]}"`, trimmed);
  const texts = trimmed.split(/\s+/);
  if (texts.length === 6) unsupported('a 6th (seconds) field', trimmed);
  if (texts.length !== 5) invalid(`"${trimmed}" has ${texts.length} field${texts.length === 1 ? '' : 's'}; a cron expression needs 5 (minute hour day-of-month month day-of-week)`);
  const [minute, hour, dayOfMonth, month, dayOfWeek] = FIELDS.map((spec, index) => parseField({ text: texts[index]!, spec, expression: trimmed }));
  const minutes = sorted(minute!.values);
  const hours = sorted(hour!.values);
  const rule: CronRule = {
    expression: trimmed,
    minutes,
    hours,
    daysOfMonth: dayOfMonth!.values,
    lastDayOfMonth: dayOfMonth!.lastDay,
    months: month!.values,
    daysOfWeek: dayOfWeek!.values,
    dayOfMonthRestricted: texts[2] !== '*',
    dayOfWeekRestricted: texts[4] !== '*',
    fixedTime: minutes.length === 1 && hours.length === 1,
  };
  refuseImpossibleDate(rule);
  return rule;
}

interface CalendarDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function dayMatches(rule: CronRule, { year, month, day, weekday }: CalendarDay & { readonly weekday: number }): boolean {
  if (!rule.months.has(month)) return false;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const dayOfMonth = rule.daysOfMonth.has(day) || (rule.lastDayOfMonth && day === lastDay);
  const dayOfWeek = rule.daysOfWeek.has(weekday);
  return rule.dayOfMonthRestricted && rule.dayOfWeekRestricted ? dayOfMonth || dayOfWeek : dayOfMonth && dayOfWeek;
}

/** Minutes east of UTC in `timezone` at `atMs`. */
function offsetMinutes(timezone: string, atMs: number): number {
  return tzOffsetMinutes(timezone, new Date(atMs));
}

/** The instants one wall time on a transition day fires at, before the `now` filter. */
function transitionDayInstants({ rule, timezone, day, hour, minute, transition }: {
  rule: CronRule; timezone: string; day: CalendarDay; hour: number; minute: number; transition: number;
}): number[] {
  const candidates = tzWallToUtcCandidates({ timezone, ...day, hour, minute }).map((at) => at.getTime());
  // Spring-forward gap: a fixed time moves to the first valid instant after it; other times do not exist.
  if (candidates.length === 0) return rule.fixedTime ? [transition] : [];
  // Fall-back fold: a fixed time fires at its first occurrence only; other times follow elapsed time.
  return rule.fixedTime ? candidates.slice(0, 1) : candidates;
}

/** Every wall time the rule fires at on a matching day, earliest first. */
function* wallTimes(rule: CronRule): Generator<readonly [hour: number, minute: number]> {
  for (const hour of rule.hours) for (const minute of rule.minutes) yield [hour, minute];
}

/** No offset change around this day (the usual case): wall times map to instants in order. */
function firstFireSteady({ rule, day, offset, nowMs }: { rule: CronRule; day: CalendarDay; offset: number; nowMs: number }): number | null {
  for (const [hour, minute] of wallTimes(rule)) {
    const at = Date.UTC(day.year, day.month - 1, day.day, hour, minute) - offset * MINUTE_MS;
    if (at > nowMs) return at;
  }
  return null;
}

/** The instants one wall time fires at on a day with an offset change at `transition`. */
function instantsAcrossTransition({ rule, timezone, day, hour, minute, before, after, transition }: {
  rule: CronRule; timezone: string; day: CalendarDay; hour: number; minute: number; before: number; after: number; transition: number;
}): number[] {
  const naive = Date.UTC(day.year, day.month - 1, day.day, hour, minute);
  const beforeAt = naive - before * MINUTE_MS;
  const afterAt = naive - after * MINUTE_MS;
  const beforeHolds = beforeAt < transition;
  // Exactly one side of the transition holds this wall time: no gap or fold, no Intl lookup needed.
  if (beforeHolds !== (afterAt >= transition)) return [beforeHolds ? beforeAt : afterAt];
  return transitionDayInstants({ rule, timezone, day, hour, minute, transition });
}

/** The earliest instant after `nowMs` on one matching local day, or `null` if every time that day has passed. */
function firstFireOnDay({ rule, timezone, day, nowMs }: { rule: CronRule; timezone: string; day: CalendarDay; nowMs: number }): number | null {
  const midnight = Date.UTC(day.year, day.month - 1, day.day);
  // Every wall time of this local day lies in this window, since real offsets span UTC-12 to UTC+14.
  const windowStart = midnight - 14 * HOUR_MS;
  const windowEnd = midnight + DAY_MS + 12 * HOUR_MS;
  const before = offsetMinutes(timezone, windowStart);
  const after = offsetMinutes(timezone, windowEnd);
  if (before === after) return firstFireSteady({ rule, day, offset: before, nowMs });
  const transition = tzTransitionInstant({ timezone, fromMs: windowStart, toMs: windowEnd, toOffset: after });
  let best: number | null = null;
  for (const [hour, minute] of wallTimes(rule)) {
    for (const at of instantsAcrossTransition({ rule, timezone, day, hour, minute, before, after, transition })) {
      if (at > nowMs && (best === null || at < best)) best = at;
    }
  }
  return best;
}

/** A search can include today alone or up to the full cron search horizon. */
export function validateCronSearchDays(searchDays: number): void {
  if (!Number.isInteger(searchDays) || searchDays < 0 || searchDays > CRON_SEARCH_DAYS) {
    throw new RoutineScheduleError({
      code: 'ROUTINE_CRON_SEARCH_DAYS_INVALID',
      detail: `Cron searchDays must be an integer from 0 to ${CRON_SEARCH_DAYS}; got ${searchDays}`,
    });
  }
}

/**
 * The next instant strictly after `now` at which `rule` fires in `timezone`, or `null` when none
 * falls within `searchDays` local days ({@link CRON_SEARCH_DAYS}, eight years, by default) or
 * before the last date JavaScript can represent. An invalid time zone throws
 * a `ROUTINE_TIMEZONE_INVALID` schedule error.
 */
export function nextCronRunAt({ rule, timezone, now }: { readonly rule: CronRule; readonly timezone: string; readonly now: Date },
  { searchDays = CRON_SEARCH_DAYS }: { readonly searchDays?: number } = {}): Date | null {
  validateCronSearchDays(searchDays);
  const nowMs = now.getTime();
  if (Number.isNaN(nowMs)) return null;
  validateRoutineTimezone(timezone);
  const start = partsInTimezone({ timezone, atUtc: now });
  const firstMidnight = Date.UTC(start.year, start.month - 1, start.day);
  for (let index = 0; index <= searchDays; index += 1) {
    const midnight = firstMidnight + index * DAY_MS;
    // The day's search window runs 36 hours past its midnight; stop before it leaves the Date range.
    if (Number.isNaN(new Date(midnight + 2 * DAY_MS).getTime())) return null;
    const date = new Date(midnight);
    const day = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    if (!dayMatches(rule, { ...day, weekday: date.getUTCDay() })) continue;
    const at = firstFireOnDay({ rule, timezone, day, nowMs });
    if (at !== null) return new Date(at);
  }
  return null;
}
