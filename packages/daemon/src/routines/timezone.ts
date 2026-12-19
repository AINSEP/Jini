import { partsInTimezone, tzWallToUtcCandidates } from '@jini-ai/core/routine-schedule';
export { partsInTimezone, tzOffsetMinutes, tzTransitionInstant, tzWallToUtcCandidates, tzWallToUtcGapFallback, tzWallToUtcGapTransition, fixedWallTime } from '@jini-ai/core/routine-schedule';

/**
 * Resolve a YYYY-MM-DD date in an IANA timezone to its start in UTC milliseconds.
 * When a whole date is skipped, the boundary is the first instant of the following local date.
 * Invalid dates or timezone names return null.
 */
export function localDateStart({ day, timezone }: { readonly day: string; readonly timezone: string }): number | null {
  // Date.parse normalizes some invalid days, so check the round trip before using calendar parts.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const midnight = new Date(day + 'T00:00:00.000Z');
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return null;
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  try {
    const candidate = tzWallToUtcCandidates({ timezone, year, month, day: date, hour: 0, minute: 0 })[0];
    // Exact candidates account for repeated midnights. Rounded historical offsets need the search.
    if (candidate && partsInTimezone({ timezone, atUtc: candidate }).second === 0) return candidate.getTime();
    return searchLocalDateBoundary({ day, timezone, utcMidnight: midnight.getTime() });
  } catch (error) {
    // Intl reports an unrecognized timezone as a RangeError.
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function searchLocalDateBoundary({ day, timezone, utcMidnight }: { day: string; timezone: string; utcMidnight: number }): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, calendar: 'gregory', era: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const requested = Number(day.replaceAll('-', ''));
  const hourMs = 3_600_000;
  // This window brackets midnight under all IANA offsets, including a skipped day.
  let low = utcMidnight - 26 * hourMs;
  let high = utcMidnight + 26 * hourMs;
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    const rendered = localDateKey(formatter, middle);
    if (rendered >= requested) high = middle;
    else low = middle;
  }
  return high;
}

function localDateKey(formatter: Intl.DateTimeFormat, instant: number): number {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
  // Intl uses year-of-era while ISO dates use astronomical years, including year zero.
  const year = parts.era === 'BC' ? 1 - Number(parts.year) : Number(parts.year);
  return year * 10_000 + Number(parts.month) * 100 + Number(parts.day);
}
