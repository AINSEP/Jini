import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';

/** Every read, empty, for a store that could not open or cannot read. All reads are present, so a
 * page shows "not recording" rather than finding its tabs missing.
 * @returns A reader that holds nothing. */
export function createOffReader(_required: Record<string, never>): Required<Omit<ObservabilityReader, 'readVersionComparison' | 'readTestRun' | 'readRecordKinds' | 'readRecords'>> {
  const none = async () => ({ rows: [], truncated: false, recording: false });
  return {
    readAiRuns: none, readAiTotals: none, readErrorGroups: none, readErrorOccurrences: none, readCrashes: none, readResourceSamples: none,
    readResourceSeries: none, readProcessMemory: none, readFreezes: none, readWarnings: none, readJobs: none, readStartupSteps: none, readPagePaints: none,
    readPagePaintTotals: none, readProductUsage: none,
    readError: async () => ({ row: null, recording: false }),
    readJobTotals: async () => ({
      queued: 0, running: 0, stuck: null, oldestQueuedAt: null,
      succeeded: 0, failed: 0, canceled: 0, interrupted: 0, truncated: false, recording: false,
    }),
    readTraceSpans: async () => ({ spans: [], truncated: false }),
    readLaunches: async () => ({ launches: [], truncated: false, recording: false }),
    readTimings: async () => ({ rows: [], truncated: false, recording: false }),
    readSlowest: async () => [],
    readExamples: async () => [],
  };
}
