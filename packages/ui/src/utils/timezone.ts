import { fixedWallTime, partsInTimezone as routineParts, tzOffsetMinutes } from '@jini-ai/core/routine-schedule';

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

/**
 * The wall clock in `timezone` at `at` (e.g. 09:30 in `America/New_York` on a
 * winter instant). Throws Intl's own `RangeError` for an unknown timezone.
 */
export function partsInTimezone({ timezone, at }: { timezone: string; at: Date }): TimezoneParts {
  const { year, month, day, hour, minute, second } = routineParts({ timezone, atUtc: at });
  return { year, month, day, hour, minute, second };
}

/** Minutes east of UTC in `timezone` at `at` (negative west of it). */
export function timezoneOffsetMinutes({ timezone, at }: { timezone: string; at: Date }): number {
  return tzOffsetMinutes(timezone, at);
}

/** Use the scheduler's first occurrence in a fold and first valid instant after a gap. */
export function wallTimeToInstant(wall: {
  timezone: string; year: number; month: number; day: number; hour: number; minute: number;
}): Date {
  const at = fixedWallTime(wall);
  if (!at) throw new RangeError(`Invalid wall time in ${wall.timezone}`);
  return at;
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
