import type { TraceClearResult, TraceTimingsReader } from '@jini-ai/core/contracts/observability';

/**
 * What the timing tabs need from a trace store. Any `TraceTimingsReader` satisfies it, in the same
 * process or over HTTP; the parts a reader leaves out are simply not offered on screen.
 */
export type TracePort = Pick<TraceTimingsReader, 'readTimings' | 'readExamples' | 'readTraceSpans' | 'readLaunches'> & {
  /** Removes everything recorded. Without it the screen has no Clear button. */
  clearTrace?: () => Promise<TraceClearResult>;
};
