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
 * matches — callers fall back to {@link tzWallToUtcGapFallback} to land on a post-gap instant the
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
function tzOffsetMinutes(timezone: string, at: Date): number {
  const p = partsInTimezone({ timezone: timezone, atUtc: at });
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asIfUtc - at.getTime()) / 60_000);
}
