// Generic `Intl`-backed timezone helpers: detect the runtime's local IANA
// timezone, list every timezone the runtime knows about, and derive a short
// "city" label from a timezone id for compact UI display. Framework-free —
// no React, no DOM beyond the standard `Intl` global.
//
// Pure Intl utilities live here so schedule-picker and other features share the same rules.

/** A conservative fallback list used only when the runtime doesn't support
 *  `Intl.supportedValuesOf('timeZone')` (e.g. older JS engines). */
const FALLBACK_TIMEZONES = [
  'UTC',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Los_Angeles',
] as const;

/**
 * Resolve the runtime's local IANA timezone (e.g. `'America/Los_Angeles'`).
 * Falls back to `'UTC'` if `Intl` throws or resolves nothing.
 */
export function detectLocalTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Every IANA timezone id the runtime knows about (via
 * `Intl.supportedValuesOf('timeZone')`), always including `'UTC'`. Falls
 * back to a small hardcoded list on runtimes without `supportedValuesOf`.
 */
export function listSupportedTimezones(): string[] {
  try {
    const fn = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    if (typeof fn === 'function') {
      const list = fn('timeZone');
      if (Array.isArray(list) && list.length > 0) {
        return list.includes('UTC') ? list : ['UTC', ...list];
      }
    }
  } catch {
    /* fall through to the static fallback list below */
  }
  return [...FALLBACK_TIMEZONES];
}

/**
 * Short display label for a timezone id: `'UTC'` stays `'UTC'`; anything
 * else takes the last `/`-segment and replaces underscores with spaces
 * (`'America/Los_Angeles'` -> `'Los Angeles'`).
 */
export function tzCityLabel({ timezone }: { timezone: string }, _optional: Record<string, never> = {}): string {
  // `String.split` always returns an array with at least one element, so
  // `.pop()` on it is never `undefined` here — the non-null assertion just
  // satisfies `Array.prototype.pop`'s generically-optional return type.
  const last = timezone.split('/').pop()!;
  return last.replace(/_/g, ' ');
}

/** Wall-clock fields of one instant in an IANA timezone. */
export interface TimezoneParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * The wall clock in `timezone` at `at` (e.g. 09:30 in `America/New_York` on a
 * winter instant). Throws Intl's own `RangeError` for an unknown timezone.
 */
export function partsInTimezone({ timezone, at }: { timezone: string; at: Date }): TimezoneParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = formatter.formatToParts(at);
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    // Some ICU builds still report midnight as hour 24 even under `h23`.
    hour: read('hour') % 24,
    minute: read('minute'),
    second: read('second'),
  };
}

/** Minutes east of UTC in `timezone` at `at` (negative west of it). */
export function timezoneOffsetMinutes({ timezone, at }: { timezone: string; at: Date }): number {
  const parts = partsInTimezone({ timezone, at });
  const wallClockAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((wallClockAsUtc - at.getTime()) / MINUTE_MS);
}

/**
 * The instant whose wall clock in `timezone` reads the given fields. Across a
 * fall-back fold this returns the first occurrence; a wall time inside a
 * spring-forward gap resolves to the shifted instant (the offset after the
 * gap, so 02:30 becomes 03:30). Throws Intl's `RangeError` for an unknown
 * timezone.
 */
export function wallTimeToInstant({ timezone, year, month, day, hour, minute }: {
  timezone: string; year: number; month: number; day: number; hour: number; minute: number;
}): Date {
  const wallClockAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  // The offsets a day either side bracket any DST edge that day could sit on.
  const before = timezoneOffsetMinutes({ timezone, at: new Date(wallClockAsUtc - DAY_MS) });
  const after = timezoneOffsetMinutes({ timezone, at: new Date(wallClockAsUtc + DAY_MS) });
  const candidates = [...new Set([wallClockAsUtc - before * MINUTE_MS, wallClockAsUtc - after * MINUTE_MS])];
  const matching = candidates.filter((at) => wallClockMatches({ timezone, at, year, month, day, hour, minute }));
  // A fall-back fold has two matching instants: the first occurrence is the one
  // a person means. A spring-forward gap has none: use the post-gap instant.
  return new Date(matching.length > 0 ? Math.min(...matching) : Math.max(...candidates));
}

function wallClockMatches({ timezone, at, year, month, day, hour, minute }: {
  timezone: string; at: number; year: number; month: number; day: number; hour: number; minute: number;
}): boolean {
  const parts = partsInTimezone({ timezone, at: new Date(at) });
  return parts.year === year && parts.month === month && parts.day === day && parts.hour === hour && parts.minute === minute;
}

/** The `datetime-local` input text (`YYYY-MM-DDTHH:MM`) for `at` in `timezone`. */
export function dateTimeLocalValue({ timezone, at }: { timezone: string; at: number }): string {
  const parts = partsInTimezone({ timezone, at: new Date(at) });
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
  return `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

const DATE_TIME_LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * Epoch milliseconds for a `datetime-local` text read as wall time in
 * `timezone`, or `null` when the text is not a real calendar date-time.
 */
export function dateTimeLocalToInstant({ timezone, value }: { timezone: string; value: string }): number | null {
  const match = DATE_TIME_LOCAL.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return wallTimeToInstant({ timezone, year, month, day, hour, minute }).getTime();
}
