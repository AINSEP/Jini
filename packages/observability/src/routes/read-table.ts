/** @file Where each read is served. The routes and the page's client both use it, so they cannot drift. */
import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import type { QueryKey } from './query.js';

export interface ReadDefinition {
  readonly id: string;
  readonly path: string;
  readonly method: keyof ObservabilityReader;
  readonly keys: readonly QueryKey[];
  readonly required?: readonly QueryKey[];
  /** Names a bare array, so that every answer is an object. */
  readonly wrap?: string;
}

const RANGE = ['since', 'until', 'appVersion', 'limit'] as const;
const LAUNCH = ['since', 'until', 'appVersion', 'arch', 'limit'] as const;
const TIMING = [...LAUNCH, 'kinds', 'nameContains'] as const;
const AI = [...RANGE, 'agentId', 'model', 'outcome'] as const;
const PROCESS = [...RANGE, 'roles'] as const;

export const READS: readonly ReadDefinition[] = [
  { id: 'record_kinds', path: '/record-kinds', method: 'readRecordKinds', keys: [] },
  { id: 'records', path: '/records', method: 'readRecords', keys: [...RANGE, 'kind', 'recordId', 'latest', 'outcome'], required: ['kind'] },
  { id: 'test_run', path: '/test-runs/evidence', method: 'readTestRun', keys: ['testRunId', 'limit'], required: ['testRunId'] },
  { id: 'version_comparison', path: '/versions/comparison', method: 'readVersionComparison',
    keys: ['releaseKind', 'baseline', 'candidate', 'since', 'until', 'minCount'], required: ['releaseKind', 'baseline', 'candidate'] },
  { id: 'timings', path: '/timings', method: 'readTimings', keys: [...TIMING, 'sort', 'minCount', 'activeFailures'] },
  { id: 'timing_examples', path: '/timings/examples', method: 'readExamples', keys: [...LAUNCH, 'kind', 'name'], required: ['kind', 'name'], wrap: 'examples' },
  { id: 'timing_slowest', path: '/timings/slowest', method: 'readSlowest', keys: TIMING, wrap: 'traces' },
  { id: 'trace_spans', path: '/timings/spans', method: 'readTraceSpans', keys: ['traceId', 'limit'], required: ['traceId'] },
  { id: 'launches', path: '/timings/launches', method: 'readLaunches', keys: LAUNCH },
  { id: 'ai_runs', path: '/ai/runs', method: 'readAiRuns', keys: AI },
  { id: 'ai_totals', path: '/ai/totals', method: 'readAiTotals', keys: [...AI, 'activeFailures'] },
  { id: 'error_groups', path: '/errors', method: 'readErrorGroups', keys: [...RANGE, 'origins', 'excludeOrigins'] },
  { id: 'error_occurrences', path: '/errors/occurrences', method: 'readErrorOccurrences', keys: [...RANGE, 'groupId'], required: ['groupId'] },
  { id: 'error', path: '/errors/by-id', method: 'readError', keys: ['errorId'], required: ['errorId'] },
  { id: 'crashes', path: '/crashes', method: 'readCrashes', keys: PROCESS },
  { id: 'resource_samples', path: '/resources/samples', method: 'readResourceSamples', keys: PROCESS },
  { id: 'resource_series', path: '/resources/series', method: 'readResourceSeries', keys: [...PROCESS, 'bucketMs'], required: ['bucketMs'] },
  { id: 'process_memory', path: '/resources/processes', method: 'readProcessMemory', keys: PROCESS },
  { id: 'freezes', path: '/freezes', method: 'readFreezes', keys: PROCESS },
  { id: 'warnings', path: '/warnings', method: 'readWarnings', keys: RANGE },
  { id: 'jobs', path: '/jobs', method: 'readJobs', keys: [...RANGE, 'states', 'stuckAfterMs'] },
  { id: 'job_totals', path: '/jobs/totals', method: 'readJobTotals', keys: ['since', 'until', 'appVersion', 'stuckAfterMs', 'activeFailures'] },
  { id: 'product_usage', path: '/product-usage', method: 'readProductUsage', keys: RANGE },
  { id: 'startup_steps', path: '/startup', method: 'readStartupSteps', keys: [...PROCESS, 'launchId'] },
  { id: 'page_paints', path: '/page-paints', method: 'readPagePaints', keys: RANGE },
  { id: 'page_paint_totals', path: '/page-paints/totals', method: 'readPagePaintTotals', keys: RANGE },
];

