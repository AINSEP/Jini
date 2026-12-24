/** @file The memory of this one process, judged by the support bundle's growth detector. It says on
 * every reading whether memory is still past a limit; showing it once a day is the watch's job. */
import type { RunawaySettings } from '@jini-ai/core/contracts/observability-module';
import { createMemoryGrowthDetector, memorySeriesFloorsMb } from '../support-bundle/memory-growth.js';
import { subjectKey, type Met, type Minute } from './meters.js';

const MB = 1_000_000;
/** The detector's floor span, which an over-limit reading has held for. */
const FLOOR_MS = 15 * 60_000;
const SUBJECT = { cause: 'memory' } as const;

export function createRunawayMemory({ now }: { now: () => number }) {
  // No rate limit: the watch needs to hear each minute that a limit is still passed.
  const detector = createMemoryGrowthDetector({ now }, { rateLimitMs: 0, floorMs: FLOOR_MS });

  return ({ rssBytes, at, settings }: { rssBytes: number; at: number; settings: RunawaySettings }): Met | undefined => {
    const { memoryGrowthMb: growthMb, memoryLimitMb: limitMb } = settings;
    const [warning] = detector.observe({ processes: [{ id: 0, kind: 'process', rssBytes }] }, { growthMb, limitMb });
    if (warning === undefined) return undefined;
    const { earlyMb, lateMb } = memorySeriesFloorsMb({ series: warning.series, at }, { floorMs: FLOOR_MS });
    if (warning.reason === 'rss-limit') {
      return { subject: SUBJECT, since: at - FLOOR_MS, value: lateMb * MB, limit: limitMb * MB, memoryValue: 'in_use' };
    }
    return { subject: SUBJECT, since: warning.series[0]!.at, value: (lateMb - earlyMb) * MB, limit: growthMb * MB, memoryValue: 'added' };
  };
}

/** The minute with what was seen of memory added to it. */
export function withMemory({ minute, memory }: { minute: Minute; memory: Met | undefined }): Minute {
  if (memory === undefined) return minute;
  return {
    met: new Map([...minute.met, [subjectKey(SUBJECT), memory]]),
    atLimit: subject => subject.cause === 'memory' || minute.atLimit(subject),
  };
}
