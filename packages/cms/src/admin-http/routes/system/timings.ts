import type { SlowTrace, TraceTimingsReader, TraceTimingsReport } from '@jini-ai/core/contracts/observability';
import { defineJsonRoute, ok } from '@jini-ai/core/contracts/server';
import { rejectRoute } from '@jini-ai/core/errors/route-refusal';

/**
 * @file Duration reports over the server's trace store.
 *
 * - `GET /api/admin/v1/workspaces/:workspaceId/system/timings` (`kind`, `since`): one row per kind
 *   and name, slowest first. `recording: false` when the host wired no trace store.
 * - `GET .../system/timings/slowest` (`kind`, `name`, `since`): that group's slowest spans.
 *
 * Browser measurements arrive through the browser observability ingress, not here.
 */

/** The collaborators the report routes read; `timings` is absent when nothing is being recorded. */
export interface TimingsRouteDeps { timings?: TraceTimingsReader }

export interface TimingsPrincipal { id: string }

export interface TimingsResult extends TraceTimingsReport { recording: boolean }

export interface TimingsInput { query: Record<string, unknown> }

// The screen filters by kind itself, so it needs every group the store will give.
const MAX_GROUPS = 500;
const EXAMPLES = 10;
// The store matches names by substring, so ask for more than are shown and keep the exact name.
const EXAMPLE_CANDIDATES = 100;

/** Express parses `?a=1&a=2` into an array; the first value is the one validated. */
function queryText(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first !== '' ? first : undefined;
}

function sinceFilter(query: Record<string, unknown>): { since?: number } {
  const text = queryText(query, 'since');
  if (text === undefined) return {};
  const since = Number(text);
  if (!Number.isFinite(since) || since < 0) rejectRoute({ status: 400, error: "'since' must be epoch milliseconds", code: 'VALIDATION_ERROR' });
  return { since };
}

/** `GET .../system/timings`: `system.read`-gated. */
export const timingsRoute = defineJsonRoute<TimingsInput, TimingsResult, TimingsRouteDeps, TimingsPrincipal>({
  method: 'get',
  path: '/api/admin/v1/workspaces/:workspaceId/system/timings',
  parse: (raw) => ok({ value: { query: raw.query } }),
  handle: async ({ input, deps, authorize }) => {
    if (!authorize) throw new Error('timings route has no authorizer');
    await authorize({ permission: 'system.read', entityType: 'timings' });
    if (!deps.timings) return ok({ value: { recording: false, rows: [], truncated: false } });
    const kind = queryText(input.query, 'kind');
    const report = await deps.timings.readTimings({ ...sinceFilter(input.query), ...(kind === undefined ? {} : { kinds: [kind] }), sort: 'p95', limit: MAX_GROUPS });
    return ok({ value: { recording: true, ...report } });
  },
});

/** `GET .../system/timings/slowest`: `system.read`-gated. */
export const slowestTimingsRoute = defineJsonRoute<TimingsInput, { traces: readonly SlowTrace[] }, TimingsRouteDeps, TimingsPrincipal>({
  method: 'get',
  path: '/api/admin/v1/workspaces/:workspaceId/system/timings/slowest',
  parse: (raw) => ok({ value: { query: raw.query } }),
  handle: async ({ input, deps, authorize }) => {
    if (!authorize) throw new Error('slowest timings route has no authorizer');
    await authorize({ permission: 'system.read', entityType: 'timings' });
    const kind = queryText(input.query, 'kind');
    const name = queryText(input.query, 'name');
    if (kind === undefined || name === undefined) rejectRoute({ status: 400, error: "'kind' and 'name' are required", code: 'VALIDATION_ERROR' });
    if (!deps.timings) return ok({ value: { traces: [] } });
    const found = await deps.timings.readSlowest({ ...sinceFilter(input.query), kinds: [kind], nameContains: name, limit: EXAMPLE_CANDIDATES });
    return ok({ value: { traces: found.filter((trace) => trace.span.name === name).slice(0, EXAMPLES) } });
  },
});
