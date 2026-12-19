/**
 * @file The timezone math under every routine schedule: wall-clock parts of an instant, and the UTC
 * instants a wall-clock time maps to (none in a spring gap, two in a fall fold). Moved verbatim out
 * of {@link ./schedule.js} so {@link ./cron.js} can use it without a runtime import cycle
 * (`schedule.ts` dispatches cron schedules to `cron.ts`); `schedule.ts` re-exports the public
 * helpers, so its exported surface is unchanged. Its only dependency is `Intl.DateTimeFormat`.
 */
import type { Weekday } from './types.js';

/**
 * Returns the wall-clock parts of `atUtc` rendered in `timezone`. Uses `Intl.DateTimeFormat`. If
 * the timezone is invalid the formatter throws — callers catch upstream.
 *
 * Exported for the same reason as {@link tzWallToUtcCandidates}/{@link tzWallToUtcGapFallback}:
 * its two defensive fallbacks (an Intl-reported hour of `"24"` at local midnight in some
 * locale/zone combinations, and an unrecognized weekday abbreviation) are ICU-implementation
 * edge cases no timezone on this test runner's ICU data naturally triggers — directly testable
 * with a mocked `Intl.DateTimeFormat.prototype.formatToParts` instead of left unreachable.
 */
export function partsInTimezone({ timezone, atUtc }: { readonly timezone: string; readonly atUtc: Date }
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: Weekday;
} {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
  const parts = dtf.formatToParts(atUtc);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '0';
  const weekdayStr = get('weekday');
  const weekdayMap: Record<string, Weekday> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  let h = Number(get('hour'));
  // Intl emits "24" at midnight in some locales/zones; normalize to 0.
  if (h === 24) h = 0;
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: h,
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: weekdayMap[weekdayStr] ?? 0,
  };
}

/**
 * Returns every UTC instant at which the wall clock in `timezone` reads the requested Y-M-D h:m,
 * sorted ascending. Most days have exactly one match. On a fall-back transition day the requested
 * time inside the repeated hour has two matches (one before the transition, one after); outside
 * that hour it still has one. On a spring-forward gap the requested time inside the gap has zero
 * matches — callers use {@link tzWallToUtcGapTransition} to land on the transition instant the
 * same day. Probes offsets at three reference points across the day so that both pre- and
 * post-transition offsets are sampled regardless of which side of the transition `tentative`
 * happens to land on. Returns `[]` if `timezone` is invalid.
 *
 * Exported (unlike this module's other low-level helpers) so its own `catch` branch is directly
 * unit-testable: {@link nextWallTimeMatching} already calls
 * the unguarded `partsInTimezone` earlier in its own loop body, so an invalid timezone throws
 * there first — this function's defensive catch is otherwise unreachable through that call path.
 * The local-day helper also reuses these candidates to find the earliest midnight.
 */
export function tzWallToUtcCandidates({ timezone, year, month, day, hour, minute }: { readonly timezone: string; readonly year: number; readonly month: number; readonly day: number; readonly hour: number; readonly minute: number }
): Date[] {
  try {
    const tentative = Date.UTC(year, month - 1, day, hour, minute, 0);
    const probeOffsetsMs = [-12, 0, 12].map((h) => h * 60 * 60_000);
    const seen = new Set<number>();
    const out: Date[] = [];
    for (const dms of probeOffsetsMs) {
      const off = tzOffsetMinutes(timezone, new Date(tentative + dms));
      const cand = new Date(tentative - off * 60_000);
      const t = cand.getTime();
      if (seen.has(t)) continue;
      if (matchesWallClock(timezone, cand, year, month, day, hour, minute)) {
        seen.add(t);
        out.push(cand);
      }
    }
    return out.sort((a, b) => a.getTime() - b.getTime());
  } catch {
    return [];
  }
}

/**
 * Spring-forward gap fallback: when the requested wall time doesn't exist in `timezone` on this
 * day (clocks jumped over it), return the later of the two probe candidates. That instant has
 * crossed the transition and renders as the first valid post-gap wall time, so a routine still
 * fires today instead of firing an hour early before the gap. Returns `null` if `timezone` is
 * invalid.
 *
 * Exported for the same reason as {@link tzWallToUtcCandidates} — its own `catch` branch is
 * otherwise unreachable through {@link nextWallTimeMatching}'s call path.
 */
export function tzWallToUtcGapFallback({ timezone, year, month, day, hour, minute }: { readonly timezone: string; readonly year: number; readonly month: number; readonly day: number; readonly hour: number; readonly minute: number }
): Date | null {
  try {
    const tentative = Date.UTC(year, month - 1, day, hour, minute, 0);
    const t1 = tzOffsetMinutes(timezone, new Date(tentative));
    const candidate1 = new Date(tentative - t1 * 60_000);
    const t2 = tzOffsetMinutes(timezone, candidate1);
    const candidate2 = new Date(tentative - t2 * 60_000);
    return candidate1.getTime() > candidate2.getTime() ? candidate1 : candidate2;
  } catch {
    return null;
  }
}

/**
 * Spring-forward gap, the cron rule: when the requested wall time doesn't exist in `timezone` on
 * this day, return the transition instant itself, the first valid wall time after the gap (02:30
 * in Los Angeles on 2026-03-08 gives 03:00 PDT, 10:00Z). Preset schedules and fixed-time cron both
 * use this, so `daily 02:30` and `30 2 * * *` fire at the same instant. Returns `null` if
 * `timezone` is invalid or the instant cannot be represented.
 *
 * The two probes are the requested wall time read with the offset on each side of the
 * transition. For a time inside a gap they straddle the transition by construction (one offset
 * puts it before, the other after), so a binary search between them finds it.
 */
export function tzWallToUtcGapTransition({ timezone, year, month, day, hour, minute }: { readonly timezone: string; readonly year: number; readonly month: number; readonly day: number; readonly hour: number; readonly minute: number }
): Date | null {
  try {
    const tentative = Date.UTC(year, month - 1, day, hour, minute, 0);
    const candidate1 = tentative - tzOffsetMinutes(timezone, new Date(tentative)) * 60_000;
    const candidate2 = tentative - tzOffsetMinutes(timezone, new Date(candidate1)) * 60_000;
    const toMs = Math.max(candidate1, candidate2);
    const toOffset = tzOffsetMinutes(timezone, new Date(toMs));
    return new Date(tzTransitionInstant({ timezone, fromMs: Math.min(candidate1, candidate2), toMs, toOffset }));
  } catch {
    return null;
  }
}

/**
 * The first millisecond in `(fromMs, toMs]` whose offset is `toOffset`, given `fromMs` has another
 * offset: the instant the clocks change. Shared by the preset gap rule above and {@link ./cron.js}.
 */
export function tzTransitionInstant({ timezone, fromMs, toMs, toOffset }: { readonly timezone: string; readonly fromMs: number; readonly toMs: number; readonly toOffset: number }): number {
  let low = fromMs;
  let high = toMs;
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (tzOffsetMinutes(timezone, new Date(middle)) === toOffset) high = middle;
    else low = middle;
  }
  return high;
}

function matchesWallClock(
  timezone: string,
  at: Date,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): boolean {
  const p = partsInTimezone({ timezone: timezone, atUtc: at });
  const sameDate = p.year === year && p.month === month && p.day === day;
  return sameDate && p.hour === hour && p.minute === minute;
}

/** Minutes east of UTC for `timezone` at instant `at`. e.g. Asia/Shanghai returns 480. */
export function tzOffsetMinutes(timezone: string, at: Date): number {
  const p = partsInTimezone({ timezone: timezone, atUtc: at });
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asIfUtc - at.getTime()) / 60_000);
}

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
