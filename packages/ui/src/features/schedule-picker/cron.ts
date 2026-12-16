/**
 * Five-field cron (`minute hour day-of-month month day-of-week`) for the
 * schedule picker's Cron mode: parsing/validation and a next-runs preview,
 * read as wall time in an IANA timezone.
 *
 * No cron parser lives in `@jini-ai/core` (checked), and this package cannot
 * depend on the daemon's, so this mirrors the daemon routines parser's
 * accepted grammar and error style: `*`, numbers, lists, ranges, steps
 * (`*\/15`, `7-11/2`, `5/10`), month names `JAN`-`DEC` and day names
 * `SUN`-`SAT` in any case (also inside ranges and lists), `7` as Sunday, and
 * `L` (last day of the month) in day-of-month. Quartz extras (`W`, `#`, `?`,
 * `5L`, `@daily` macros, a 6th seconds field) are refused by name rather than
 * silently read some other way.
 *
 * Day matching follows croner, like the daemon: when both day fields are
 * restricted (neither is exactly `*`) a day matches either one; otherwise
 * both must match.
 */
import { partsInTimezone, wallTimeToInstant } from '../../utils/timezone.js';

/** The machine codes a rejected expression carries; each is also the first word of the message. */
export type CronExpressionErrorCode = 'CRON_INVALID' | 'CRON_UNSUPPORTED' | 'CRON_NEVER_FIRES';

/** A cron expression that cannot be used. The message starts with the code: `CRON_INVALID: cron field "minute" has "61", outside 0-59, in "61 * * * *"`. */
export class CronExpressionError extends Error {
  readonly code: CronExpressionErrorCode;
  constructor({ code, detail }: { readonly code: CronExpressionErrorCode; readonly detail: string }) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.name = 'CronExpressionError';
  }
}

/** A parsed cron expression. Build one with {@link parseCronExpression}; the sets hold the values each field allows. */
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
}

/**
 * How many local days {@link nextCronRunTimes} walks before giving up: eight
 * years, the same bound the daemon uses (the longest real wait is a 29
 * February rule across a skipped century leap year).
 */
export const CRON_SEARCH_DAYS = 8 * 366;

const MAX_EXPRESSION_LENGTH = 256;
const DAY_MS = 86_400_000;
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
  throw new CronExpressionError({ code: 'CRON_INVALID', detail });
}

function unsupported(subject: string, expression: string): never {
  throw new CronExpressionError({ code: 'CRON_UNSUPPORTED', detail: `${subject} in "${expression}" is not supported; ${SUPPORTED_SYNTAX}` });
}

interface ParsedField {
  readonly values: Set<number>;
  readonly lastDay: boolean;
}

/** Swaps month or day names for their numbers. A day range ending in `SUN` ends at 7, so `FRI-SUN` is Friday to Sunday. */
function replaceNames(item: string, spec: FieldSpec): string {
  const { names, nameBase = 0 } = spec;
  if (!names) return item;
  const sundayEnd = spec.name === 'day-of-week' ? item.replace(/-SUN(?=\/|$)/, '-7') : item;
  return sundayEnd.replace(/[A-Z]+/g, (word) => {
    const index = names.indexOf(word);
    return index < 0 ? word : String(index + nameBase);
  });
}

/** Refuses a word left after name replacement: `W`, `LW` and any other use of `L` (`L-2`, `5L`) are unsupported; other words are typos. */
function refuseLetters({ item, upper, spec, expression }: { item: string; upper: string; spec: FieldSpec; expression: string }): void {
  const word = /[A-Z]+/.exec(upper)?.[0];
  if (word === undefined) return;
  if (word === 'W' || word === 'LW') unsupported(`"${word}"`, expression);
  if (word === 'L') unsupported(`"${item}"`, expression);
  const named = spec.names ? ` or a ${spec.name === 'month' ? 'month' : 'day'} name` : '';
  invalid(`cron field "${spec.name}" has "${item}", which is not a number${named}, in "${expression}"`);
}

function checkInRange({ text, spec, expression }: { text: string; spec: FieldSpec; expression: string }): number {
  const value = Number(text);
  if (value < spec.min || value > spec.max) invalid(`cron field "${spec.name}" has "${text}", outside ${spec.min}-${spec.max}, in "${expression}"`);
  return value;
}

const ITEM_PATTERN = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/;

/** Splits one list item into its start, end and step texts, refusing a shape cron does not have (`*-5`, `1-2-3`). */
function matchItem({ item, upper, spec, expression }: { item: string; upper: string; spec: FieldSpec; expression: string }): RegExpExecArray {
  const match = ITEM_PATTERN.exec(upper);
  if (!match || (match[1] === '*' && match[2] !== undefined)) {
    invalid(`cron field "${spec.name}" has "${item}", which is not a valid value, in "${expression}"`);
  }
  return match;
}

/** Where an item's range ends: `*` spans the field (a day-of-week `*` stops at 6, so Sunday is not counted twice), `5/10` runs to the field's end. */
function itemEnd({ startText, endText, stepText, start, spec, expression }: {
  startText: string; endText: string | undefined; stepText: string | undefined; start: number; spec: FieldSpec; expression: string;
}): number {
  if (startText === '*') return spec.name === 'day-of-week' ? 6 : spec.max;
  if (endText !== undefined) return checkInRange({ text: endText, spec, expression });
  return stepText === undefined ? start : spec.max;
}

/** Adds one list item (`*`, `5`, `1-5`, `*\/15`, `7-11/2`, `5/10`) to `values`. */
function addItem({ item, upper, spec, expression, values }: { item: string; upper: string; spec: FieldSpec; expression: string; values: Set<number> }): void {
  const [, startText, endText, stepText] = matchItem({ item, upper, spec, expression });
  const step = stepText === undefined ? 1 : Number(stepText);
  if (step < 1) invalid(`cron field "${spec.name}" has "${item}", whose step must be at least 1, in "${expression}"`);
  const start = startText === '*' ? spec.min : checkInRange({ text: startText!, spec, expression });
  const end = itemEnd({ startText: startText!, endText, stepText, start, spec, expression });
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
    const upper = replaceNames(item.toUpperCase(), spec);
    if (spec.name === 'day-of-month' && upper === 'L') {
      lastDay = true;
      continue;
    }
    refuseLetters({ item, upper, spec, expression });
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
  if (!reachable) throw new CronExpressionError({ code: 'CRON_NEVER_FIRES', detail: `"${rule.expression}" never matches a real date` });
}

/**
 * Parses a 5-field cron expression. Throws {@link CronExpressionError} with
 * `CRON_INVALID` (malformed or out of range), `CRON_UNSUPPORTED` (valid in some
 * other cron dialect, not here) or `CRON_NEVER_FIRES` (no real date matches).
 */
export function parseCronExpression(expression: string): CronRule {
  if (typeof expression !== 'string' || expression.trim() === '') invalid('a cron expression must be a non-empty string');
  const trimmed = expression.trim();
  if (trimmed.length > MAX_EXPRESSION_LENGTH) invalid(`a cron expression must be at most ${MAX_EXPRESSION_LENGTH} characters; this one has ${trimmed.length}`);
  if (trimmed.startsWith('@')) unsupported(`"${trimmed.split(/\s+/)[0]}"`, trimmed);
  const texts = trimmed.split(/\s+/);
  if (texts.length === 6) unsupported('a 6th (seconds) field', trimmed);
  if (texts.length !== 5) invalid(`"${trimmed}" has ${texts.length} field${texts.length === 1 ? '' : 's'}; a cron expression needs 5 (minute hour day-of-month month day-of-week)`);
  const [minute, hour, dayOfMonth, month, dayOfWeek] = FIELDS.map((spec, index) => parseField({ text: texts[index]!, spec, expression: trimmed }));
  const rule: CronRule = {
    expression: trimmed,
    minutes: sorted(minute!.values),
    hours: sorted(hour!.values),
    daysOfMonth: dayOfMonth!.values,
    lastDayOfMonth: dayOfMonth!.lastDay,
    months: month!.values,
    daysOfWeek: dayOfWeek!.values,
    dayOfMonthRestricted: texts[2] !== '*',
    dayOfWeekRestricted: texts[4] !== '*',
  };
  refuseImpossibleDate(rule);
  return rule;
}

/** The first problem with `expression`, or `null` when it parses. */
export function cronExpressionError(expression: string): string | null {
  try {
    parseCronExpression(expression);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** What the Cron mode shows under its input: an error message, or the next runs. */
export interface CronPreview {
  readonly error: string | null;
  readonly runs: Date[];
}

/**
 * {@link nextRunsForRule} from the raw expression, with any failure folded into
 * `error` instead of thrown, so a render never throws on half-typed input or an
 * unknown timezone.
 */
export function cronPreview({ expression, timezone, now, count = 3 }: {
  readonly expression: string; readonly timezone: string; readonly now: Date; readonly count?: number;
}): CronPreview {
  try {
    return { error: null, runs: nextRunsForRule({ rule: parseCronExpression(expression), timezone, now, count }) };
  } catch (error) {
    if (error instanceof CronExpressionError) return { error: error.message, runs: [] };
    const detail = error instanceof RangeError ? `Invalid timezone: ${timezone}` : error instanceof Error ? error.message : String(error);
    return { error: `CRON_INVALID: ${detail}`, runs: [] };
  }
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

/** Every wall time the rule fires at on a matching day, earliest first. */
function* wallTimes(rule: CronRule): Generator<readonly [hour: number, minute: number]> {
  for (const hour of rule.hours) for (const minute of rule.minutes) yield [hour, minute];
}

/**
 * Up to `count` run instants strictly after `now` for a parsed rule, in
 * `timezone`, in order; fewer when the rule stops matching inside
 * {@link CRON_SEARCH_DAYS}. A wall time repeated by a fall-back DST fold is
 * reported once (its first occurrence), which is enough for a preview.
 */
export function nextRunsForRule({ rule, timezone, now, count = 3 }: {
  readonly rule: CronRule; readonly timezone: string; readonly now: Date; readonly count?: number;
}, { searchDays = CRON_SEARCH_DAYS }: { readonly searchDays?: number } = {}): Date[] {
  const runs: Date[] = [];
  const start = partsInTimezone({ timezone, at: now });
  const firstMidnight = Date.UTC(start.year, start.month - 1, start.day);
  let after = now.getTime();
  for (let index = 0; index <= searchDays && runs.length < count; index += 1) {
    const midnight = firstMidnight + index * DAY_MS;
    const date = new Date(midnight);
    const day = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    if (!dayMatches(rule, { ...day, weekday: date.getUTCDay() })) continue;
    for (const [hour, minute] of wallTimes(rule)) {
      const at = wallTimeToInstant({ timezone, ...day, hour, minute });
      if (at.getTime() <= after) continue;
      runs.push(at);
      after = at.getTime();
      if (runs.length === count) break;
    }
  }
  return runs;
}

/** {@link nextRunsForRule} from the raw expression; throws {@link CronExpressionError} when it does not parse. */
export function nextCronRunTimes({ expression, timezone, now, count = 3 }: {
  readonly expression: string; readonly timezone: string; readonly now: Date; readonly count?: number;
}, options: { readonly searchDays?: number } = {}): Date[] {
  return nextRunsForRule({ rule: parseCronExpression(expression), timezone, now, count }, options);
}

/** Plain-English label for one previewed run, in the schedule's timezone. */
export function formatCronRunTime({ at, timezone }: { at: Date; timezone: string }): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(at);
  } catch {
    return at.toISOString();
  }
}
