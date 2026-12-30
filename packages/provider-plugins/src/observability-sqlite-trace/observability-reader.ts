/**
 * @file Every read of one trace file: the timing reads plus runs, errors, processes and jobs. Each
 * opens the file read-only, reads one snapshot and returns a bounded result.
 */
import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import { read, type ReadContext, type TraceObservabilitySource } from './observability-read-context.js';
import { readAiRuns, readAiTotals } from './observability-reads-ai.js';
import { readError, readErrorGroups, readErrorOccurrences } from './observability-reads-errors.js';
import { readJobs, readJobTotals } from './observability-reads-jobs.js';
import {
  readCrashes, readFreezes, readPagePaints, readPagePaintTotals, readProcessMemory, readResourceSamples, readResourceSeries, readStartupSteps,
} from './observability-reads-process.js';
import { readProductUsage } from './product-events.js';
import { readWarnings } from './observability-reads-warnings.js';
import { readTestRun } from './test-run-evidence.js';
import { compareVersions, readVersions } from './version-comparison.js';
import { createTraceTimingsReader } from './timings.js';

export type { TraceObservabilitySource } from './observability-read-context.js';

export function createTraceObservabilityReader(source: TraceObservabilitySource): Required<ObservabilityReader> {
  const reading = <Query extends object, Result>(work: (context: ReadContext, query: Query) => Result) => (
    (query: Query = {} as Query) => read(source, context => work(context, query)));
  const limits = source.stuck ?? {};
  const timings = createTraceTimingsReader(source);
  return {
    ...timings,
    readTestRun: reading(readTestRun),
    readVersions: reading(readVersions),
    readVersionComparison: query => compareVersions(source, query),
    readAiRuns: reading(readAiRuns),
    readAiTotals: reading(readAiTotals),
    readErrorGroups: reading(readErrorGroups),
    readErrorOccurrences: reading(readErrorOccurrences),
    readError: reading(readError),
    readCrashes: reading(readCrashes),
    readResourceSamples: reading(readResourceSamples),
    readResourceSeries: query => read(source, context => readResourceSeries(context, query)),
    readProcessMemory: reading(readProcessMemory),
    readFreezes: reading(readFreezes),
    readWarnings: reading(readWarnings),
    readJobs: reading((context, query) => readJobs(context, query, limits)),
    readJobTotals: reading((context, query) => readJobTotals(context, query, limits)),
    readProductUsage: reading((context, query) => ({
      ...readProductUsage(context, query, source.productApp), recording: source.productRecording ?? false,
    })),
    readStartupSteps: reading(readStartupSteps),
    readPagePaints: reading(readPagePaints),
    readPagePaintTotals: reading(readPagePaintTotals),
  };
}
