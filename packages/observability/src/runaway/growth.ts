/** @file Storage that keeps growing, judged from sizes read from time to time: at least
 * `storageHourlyMb` in each of the last 3 hours, or `storageJumpMb` within one. */
import type { RunawaySettings, StorageSize } from '@jini-ai/core/contracts/observability-module';
import { MAX_NAMES, MINUTE_MS, subjectKey, type Met } from './meters.js';

const MB = 1_000_000;
const HOUR_MS = 60 * MINUTE_MS;
const STEADY_HOURS = 3;
/** A reading this much short of a whole hour old still stands for that hour. */
const SLACK_MS = MINUTE_MS;
const KEEP_MS = STEADY_HOURS * HOUR_MS + 10 * MINUTE_MS;
/** With no newer reading than this, nothing is known to be growing. */
const STALE_MS = 30 * MINUTE_MS;

interface Reading { readonly at: number; readonly bytes: number }

/** The newest reading that is `hours` hours older than `at`. */
function hoursBefore(readings: readonly Reading[], at: number, hours: number): Reading | undefined {
  return [...readings].reverse().find(one => one.at <= at - hours * HOUR_MS + (hours === 0 ? 0 : SLACK_MS));
}

/** Judged at the newest reading. A jump within an hour is told before steady growth. */
function growing(readings: readonly Reading[], { storageHourlyMb, storageJumpMb }: RunawaySettings) {
  const newest = readings.at(-1)!;
  const first = readings.find(one => one.at >= newest.at - HOUR_MS - SLACK_MS)!;
  const jumped = newest.bytes - first.bytes;
  if (jumped >= storageJumpMb * MB) return { since: first.at, value: jumped, limit: storageJumpMb * MB };
  let later = newest;
  for (let hours = 1; hours <= STEADY_HOURS; hours++) {
    const earlier = hoursBefore(readings, newest.at, hours);
    if (earlier === undefined || later.bytes - earlier.bytes < storageHourlyMb * MB) return undefined;
    later = earlier;
  }
  return { since: later.at, value: newest.bytes - later.bytes, limit: STEADY_HOURS * storageHourlyMb * MB };
}

export function createRunawayGrowth() {
  let series = new Map<string, readonly Reading[]>();

  return {
    /** A storage left out of a reading is forgotten. */
    read({ sizes, at }: { sizes: readonly StorageSize[]; at: number }): void {
      const next = new Map<string, readonly Reading[]>();
      for (const { name, bytes } of sizes.slice(0, MAX_NAMES)) {
        if (!Number.isFinite(bytes)) continue;
        const kept = (series.get(name) ?? []).filter(one => one.at >= at - KEEP_MS);
        next.set(name, [...kept, { at, bytes }]);
      }
      series = next;
    },
    /** What keeps growing as of `at`. */
    held({ at, settings }: { at: number; settings: RunawaySettings }): Map<string, Met> {
      const held = new Map<string, Met>();
      for (const [name, readings] of series) {
        if (at - readings.at(-1)!.at > STALE_MS) continue;
        const found = growing(readings, settings);
        const subject = { cause: 'growth', name } as const;
        if (found) held.set(subjectKey(subject), { subject, ...found });
      }
      return held;
    },
    clear(): void {
      series.clear();
    },
  };
}
