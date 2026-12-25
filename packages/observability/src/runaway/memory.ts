/** @file The memory of this one process, judged by the support bundle's growth detector: resident
 * memory, and the JavaScript heap when it is given. It says on every reading whether memory is still
 * past a limit; showing it once a day is the watch's job. */
import type { RunawaySettings } from '@jini-ai/core/contracts/observability-module';
import {
  createMemoryGrowthDetector, memorySeriesFloorsMb, type HeapGrowthWarning, type MemoryGrowthWarning,
} from '../memory-growth.js';
import type { Met } from './meters.js';

const MB = 1_000_000;
/** The detector's floor span, which an over-limit reading has held for. */
const FLOOR_MS = 15 * 60_000;
const SUBJECT = { cause: 'memory' } as const;

const samplesOf = (warning: MemoryGrowthWarning | HeapGrowthWarning): { at: number; mb: number }[] =>
  (warning.reason === 'heap-growth'
    ? warning.series.map(({ at, heapMb }) => ({ at, mb: heapMb }))
    : warning.series.map(({ at, rssMb }) => ({ at, mb: rssMb })));

export function createRunawayMemory({ now }: { now: () => number }) {
  // No rate limit: the watch needs to hear each minute that a limit is still passed.
  const detector = createMemoryGrowthDetector({ now }, { rateLimitMs: 0, floorMs: FLOOR_MS, judgeHeap: true });

  return ({ rssBytes, heapUsedBytes, at, settings }: {
    rssBytes: number; heapUsedBytes?: number | undefined; at: number; settings: RunawaySettings;
  }): Met | undefined => {
    const { memoryGrowthMb: growthMb, memoryLimitMb: limitMb } = settings;
    const reading = { id: 0, kind: 'process', rssBytes, ...(heapUsedBytes === undefined ? {} : { heapUsedBytes }) };
    const [warning] = detector.observe({ processes: [reading] }, { growthMb, limitMb });
    if (warning === undefined) return undefined;
    const series = samplesOf(warning);
    const { earlyMb, lateMb } = memorySeriesFloorsMb({ series, at }, { floorMs: FLOOR_MS });
    if (warning.reason === 'rss-limit') {
      return { subject: SUBJECT, since: at - FLOOR_MS, value: lateMb * MB, limit: limitMb * MB, memoryValue: 'in_use' };
    }
    const memoryValue = warning.reason === 'heap-growth' ? 'heap_added' : 'added';
    return { subject: SUBJECT, since: series[0]!.at, value: (lateMb - earlyMb) * MB, limit: growthMb * MB, memoryValue };
  };
}
