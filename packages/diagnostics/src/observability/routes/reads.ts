/** @file One GET route for each read the reader has. A read it does not have gets no route. */
import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import { queryOf, type QueryKey } from './query.js';
import type { RouteDefinition } from './respond.js';

interface ReadDefinition {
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
const AI = [...RANGE, 'agentId', 'model'] as const;
const PROCESS = [...RANGE, 'roles'] as const;

const READS: readonly ReadDefinition[] = [
  { id: 'timings', path: '/timings', method: 'readTimings', keys: [...TIMING, 'sort'] },
  { id: 'timing_examples', path: '/timings/examples', method: 'readExamples', keys: [...LAUNCH, 'kind', 'name'], required: ['kind', 'name'], wrap: 'examples' },
  { id: 'timing_slowest', path: '/timings/slowest', method: 'readSlowest', keys: TIMING, wrap: 'traces' },
  { id: 'trace_spans', path: '/timings/spans', method: 'readTraceSpans', keys: ['traceId', 'limit'], required: ['traceId'] },
  { id: 'launches', path: '/timings/launches', method: 'readLaunches', keys: LAUNCH },
  { id: 'ai_runs', path: '/ai/runs', method: 'readAiRuns', keys: AI },
  { id: 'ai_totals', path: '/ai/totals', method: 'readAiTotals', keys: AI },
  { id: 'error_groups', path: '/errors', method: 'readErrorGroups', keys: [...RANGE, 'origins'] },
  { id: 'crashes', path: '/crashes', method: 'readCrashes', keys: PROCESS },
  { id: 'resource_samples', path: '/resources/samples', method: 'readResourceSamples', keys: PROCESS },
  { id: 'resource_series', path: '/resources/series', method: 'readResourceSeries', keys: [...PROCESS, 'bucketMs'], required: ['bucketMs'] },
  { id: 'freezes', path: '/freezes', method: 'readFreezes', keys: PROCESS },
  { id: 'jobs', path: '/jobs', method: 'readJobs', keys: [...RANGE, 'states', 'stuckAfterMs'] },
  { id: 'job_totals', path: '/jobs/totals', method: 'readJobTotals', keys: ['since', 'until', 'appVersion', 'stuckAfterMs'] },
  { id: 'startup_steps', path: '/startup', method: 'readStartupSteps', keys: [...PROCESS, 'launchId'] },
  { id: 'page_paints', path: '/page-paints', method: 'readPagePaints', keys: RANGE },
];

function readRoute(reader: ObservabilityReader, definition: ReadDefinition): RouteDefinition {
  const { id, path, method, keys, required, wrap } = definition;
  const read = reader[method] as (this: ObservabilityReader, query: object) => Promise<unknown>;
  return {
    id, path, method: 'GET', access: 'read',
    answer: async request => {
      const result = await read.call(reader, queryOf<object>({ request, keys }, { required }));
      return wrap === undefined ? result : { [wrap]: result };
    },
  };
}

export function readRoutes(reader: ObservabilityReader): RouteDefinition[] {
  return READS.filter(({ method }) => typeof reader[method] === 'function').map(definition => readRoute(reader, definition));
}
