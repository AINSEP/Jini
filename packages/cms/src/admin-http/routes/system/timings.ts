import type {
  TraceClearResult, TraceLaunches, TraceLaunchFilter, TraceSpans, TraceTimingExample, TraceTimingSort,
  TraceTimingsReader, TraceTimingsReport,
} from '@jini-ai/core/contracts/observability';
import { defineJsonRoute, ok } from '@jini-ai/core/contracts/server';
import { rejectRoute } from '@jini-ai/core/errors/route-refusal';

/**
 * @file Duration reports over the server's trace store.
 *
 * - `GET /api/admin/v1/workspaces/:workspaceId/system/timings` (`kind` as a comma-separated list,
 *   `since`, `sort`, `appVersion`, `arch`): one row per kind and name. `recording: false` when the
 *   host wired no trace store, or wired one that is off (launches say so too).
 * - `GET .../system/timings/examples` (`kind`, `name`, `since`, `appVersion`, `arch`): that row's
 *   slowest examples.
 * - `GET .../system/timings/spans` (`traceId`): the steps of one trace.
 * - `GET .../system/timings/launches` (`since`, `appVersion`, `arch`): the recorded app launches.
 * - `POST .../system/timings/clear` (`system.write`): removes what the trace store recorded.
 *
 * `since=0` reads everything; with no `since` the store covers the last 24 hours. Browser
 * measurements arrive through the browser observability ingress, not here.
 */

/** The collaborators the report routes read; `timings` is absent when nothing is being recorded,
 *  and `clearTimings` when the host offers no way to remove what was. */
export interface TimingsRouteDeps {
  timings?: TraceTimingsReader;
  clearTimings?: () => Promise<TraceClearResult>;
}

export interface TimingsPrincipal { id: string }

export interface TimingsResult extends TraceTimingsReport { recording: boolean }

export interface TimingsInput { query: Record<string, unknown> }

// The screen filters by kind itself, so it needs every group the store will give.
const MAX_GROUPS = 500;

const SORTS: readonly TraceTimingSort[] = ['count', 'failed', 'p50', 'p90', 'p95', 'p99', 'max', 'total', 'lastSeen'];

/** Express parses `?a=1&a=2` into an array; the first value is the one validated. */
function queryText(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first !== '' ? first : undefined;
}

function invalid(error: string): never {
  return rejectRoute({ status: 400, error, code: 'VALIDATION_ERROR' });
}

function sinceFilter(query: Record<string, unknown>): { since?: number } {
  const text = queryText(query, 'since');
  if (text === undefined) return {};
  const since = Number(text);
  if (!Number.isFinite(since) || since < 0) invalid("'since' must be epoch milliseconds");
  return { since };
}

function launchFilter(query: Record<string, unknown>): TraceLaunchFilter {
  const computerFamily = queryText(query, 'computerFamily');
  const appVersion = queryText(query, 'appVersion');
  const arch = queryText(query, 'arch');
  return { ...(computerFamily === undefined ? {} : { computerFamily }), ...(appVersion === undefined ? {} : { appVersion }), ...(arch === undefined ? {} : { arch }) };
}

function kindFilter(query: Record<string, unknown>): { kinds?: readonly string[] } {
  const kinds = queryText(query, 'kind')?.split(',').filter((kind) => kind !== '') ?? [];
  return kinds.length === 0 ? {} : { kinds };
}

function sortOrder(query: Record<string, unknown>): TraceTimingSort {
  const text = queryText(query, 'sort') ?? 'p95';
  const sort = SORTS.find((candidate) => candidate === text);
  return sort ?? invalid(`'sort' must be one of ${SORTS.join(', ')}`);
}

/** `GET .../system/timings`: `system.read`-gated.
 * @deprecated Use `mountObservabilityRoutes` from `@jini-ai/observability/routes`. */
export const timingsRoute = defineJsonRoute<TimingsInput, TimingsResult, TimingsRouteDeps, TimingsPrincipal>({
  method: 'get',
  path: '/api/admin/v1/workspaces/:workspaceId/system/timings',
  parse: (raw) => ok({ value: { query: raw.query } }),
  handle: async ({ input, deps, authorize }) => {
    if (!authorize) throw new Error('timings route has no authorizer');
    await authorize({ permission: 'system.read', entityType: 'timings' });
    if (!deps.timings) return ok({ value: { recording: false, rows: [], truncated: false } });
    const report = await deps.timings.readTimings({
      ...sinceFilter(input.query), ...kindFilter(input.query), ...launchFilter(input.query),
      sort: sortOrder(input.query), limit: MAX_GROUPS,
    });
    return ok({ value: { recording: true, ...report } });
  },
});

/** `GET .../system/timings/examples`: `system.read`-gated.
 * @deprecated Use `mountObservabilityRoutes` from `@jini-ai/observability/routes`. */
export const timingExamplesRoute = defineJsonRoute<TimingsInput, { examples: readonly TraceTimingExample[] }, TimingsRouteDeps, TimingsPrincipal>({
  method: 'get',
  path: '/api/admin/v1/workspaces/:workspaceId/system/timings/examples',
  parse: (raw) => ok({ value: { query: raw.query } }),
  handle: async ({ input, deps, authorize }) => {
    if (!authorize) throw new Error('timing examples route has no authorizer');
    await authorize({ permission: 'system.read', entityType: 'timings' });
    const kind = queryText(input.query, 'kind');
    const name = queryText(input.query, 'name');
    if (kind === undefined || name === undefined) invalid("'kind' and 'name' are required");
    if (!deps.timings) return ok({ value: { examples: [] } });
    return ok({ value: { examples: await deps.timings.readExamples({ ...sinceFilter(input.query), ...launchFilter(input.query), kind, name }) } });
  },
});

/** `GET .../system/timings/spans`: `system.read`-gated.
 * @deprecated Use `mountObservabilityRoutes` from `@jini-ai/observability/routes`. */
export const timingSpansRoute = defineJsonRoute<TimingsInput, TraceSpans, TimingsRouteDeps, TimingsPrincipal>({
  method: 'get',
  path: '/api/admin/v1/workspaces/:workspaceId/system/timings/spans',
  parse: (raw) => ok({ value: { query: raw.query } }),
  handle: async ({ input, deps, authorize }) => {
    if (!authorize) throw new Error('timing spans route has no authorizer');
    await authorize({ permission: 'system.read', entityType: 'timings' });
    const traceId = queryText(input.query, 'traceId');
    if (traceId === undefined) invalid("'traceId' is required");
    const spans = await deps.timings?.readTraceSpans?.({ traceId });
    return ok({ value: spans ?? { spans: [], truncated: false } });
  },
});

/** `GET .../system/timings/launches`: `system.read`-gated.
 * @deprecated Use `mountObservabilityRoutes` from `@jini-ai/observability/routes`. */
export const timingLaunchesRoute = defineJsonRoute<TimingsInput, TraceLaunches, TimingsRouteDeps, TimingsPrincipal>({
  method: 'get',
  path: '/api/admin/v1/workspaces/:workspaceId/system/timings/launches',
  parse: (raw) => ok({ value: { query: raw.query } }),
  handle: async ({ input, deps, authorize }) => {
    if (!authorize) throw new Error('timing launches route has no authorizer');
    await authorize({ permission: 'system.read', entityType: 'timings' });
    if (!deps.timings) return ok({ value: { launches: [], truncated: false, recording: false } });
    const launches = await deps.timings.readLaunches?.({ ...sinceFilter(input.query), ...launchFilter(input.query) });
    return ok({ value: launches ?? { launches: [], truncated: false } });
  },
});

/** `POST .../system/timings/clear`: `system.write`-gated, because it cannot be undone.
 * @deprecated Use the `clear` option of
 * `mountObservabilityRoutes` from `@jini-ai/observability/routes`. */
export const timingsClearRoute = defineJsonRoute<Record<string, never>, TraceClearResult, TimingsRouteDeps, TimingsPrincipal>({
  method: 'post',
  path: '/api/admin/v1/workspaces/:workspaceId/system/timings/clear',
  parse: () => ok({ value: {} }),
  handle: async ({ deps, authorize }) => {
    if (!authorize) throw new Error('timings clear route has no authorizer');
    await authorize({ permission: 'system.write', entityType: 'timings' });
    if (!deps.clearTimings) rejectRoute({ status: 503, error: 'clearing recorded data is unavailable: this server wired no trace store' });
    return ok({ value: await deps.clearTimings() });
  },
});
