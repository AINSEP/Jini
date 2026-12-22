import type { FinishedOperation, SlowTrace, TraceTimingsReader, TraceTimingsReport } from '@jini-ai/core/contracts/observability';
import { defineJsonRoute, ok, routeReply, type RouteReply } from '@jini-ai/core/contracts/server';
import { rejectRoute } from '@jini-ai/core/errors/route-refusal';
import type { BrowserTelemetryPrincipal, BrowserTelemetryRouteDeps } from './browser-telemetry.js';

/**
 * @file Duration reports and the browser's finished page timings.
 *
 * - `GET /api/admin/v1/workspaces/:workspaceId/system/timings` (`kind`, `since`): one row per kind
 *   and name, slowest first. `recording: false` when the host wired no trace store.
 * - `GET .../system/timings/slowest` (`kind`, `name`, `since`): that group's slowest spans.
 * - `POST /api/admin/v1/telemetry/timings`: one measurement from a signed-in browser. The body is a
 *   closed shape with fixed labels, so no address, message or other free text reaches the store.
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

export interface RecordTimingRouteDeps extends Pick<BrowserTelemetryRouteDeps, 'limiter' | 'credentialKind'> {
  /** Stores one measurement, usually `recordFinishedOperation` bound to the server's port. */
  recordTiming: (operation: FinishedOperation) => void;
}

const KINDS: readonly unknown[] = ['page', 'view', 'long-task'];
const OUTCOMES: readonly unknown[] = ['loaded', 'ready', 'failed', 'abandoned', 'completed'];
const MAX_DURATION_MS = 3_600_000;
// A route pattern or fixed label: no query, fragment, space or address.
const NAME = /^[A-Za-z0-9_./:*{}[\]-]{1,200}$/;
const ATTRIBUTE_KEY = /^[a-z_]{1,40}$/;
const ATTRIBUTE_TEXT = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_ATTRIBUTES = 8;

function isAmount(value: unknown, max: number): value is number {
  return typeof value === 'number' && value >= 0 && value <= max;
}

function isAttribute([key, value]: [string, unknown]): boolean {
  if (!ATTRIBUTE_KEY.test(key)) return false;
  return typeof value === 'string' ? ATTRIBUTE_TEXT.test(value) : isAmount(value, Number.MAX_SAFE_INTEGER);
}

function areAttributes(value: unknown): value is Record<string, string | number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= MAX_ATTRIBUTES && entries.every(isAttribute);
}

const CHECKS: ReadonlyArray<readonly [string, (value: unknown) => boolean]> = [
  ['kind', (value) => KINDS.includes(value)],
  ['name', (value) => typeof value === 'string' && NAME.test(value)],
  ['startedAt', (value) => isAmount(value, Number.MAX_SAFE_INTEGER)],
  ['durationMs', (value) => isAmount(value, MAX_DURATION_MS)],
  ['outcome', (value) => OUTCOMES.includes(value)],
  ['failed', (value) => typeof value === 'boolean'],
  ['attributes', (value) => value === undefined || areAttributes(value)],
];

/** The measurement rebuilt from checked fields only, or the name of the first unusable field. */
export function parseBrowserTiming({ body }: { body: unknown }): { ok: true; operation: FinishedOperation } | { ok: false; field: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, field: 'body' };
  const record = body as Record<string, unknown>;
  const bad = CHECKS.find(([key, valid]) => !valid(record[key]));
  if (bad) return { ok: false, field: bad[0] };
  const kept = CHECKS.map(([key]) => [key, record[key]]).filter(([, value]) => value !== undefined);
  return { ok: true, operation: Object.fromEntries(kept) as unknown as FinishedOperation };
}

const reply = (status: number, body: unknown, headers?: Record<string, string>) => ok({ value: routeReply({ status, body, ...(headers ? { headers } : {}) }) });

/** `POST /api/admin/v1/telemetry/timings`: signed-in browsers only, within the telemetry budget. */
export const recordTimingRoute = defineJsonRoute<{ body: unknown }, undefined | RouteReply, RecordTimingRouteDeps, BrowserTelemetryPrincipal>({
  method: 'post',
  path: '/api/admin/v1/telemetry/timings',
  parse: (raw) => ok({ value: { body: raw.body } }),
  handle: async ({ input, deps, context }) => {
    if (deps.credentialKind({ context }) !== 'session') return reply(403, { error: 'page timings require a signed-in session', code: 'FORBIDDEN' });
    if (!context) throw new Error('page timings have no authenticated principal');
    const budget = await deps.limiter.check({ key: context.id });
    if (!budget.allowed) return reply(429, { error: 'too many telemetry events', code: 'RATE_LIMIT_EXCEEDED' }, { 'Retry-After': String(budget.retryAfterSeconds) });
    const parsed = parseBrowserTiming({ body: input.body });
    if (!parsed.ok) return reply(400, { error: `'${parsed.field}' is not usable`, code: 'INVALID_INPUT' });
    deps.recordTiming(parsed.operation);
    return ok({ value: undefined });
  },
}, { successStatus: 204 });
