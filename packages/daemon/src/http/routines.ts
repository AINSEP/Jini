import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { readOptionalBoolean } from './optional-fields.js';
import type { DaemonRouteHost } from './route-host.js';
import { gatedJsonRoute, type DaemonRoute } from './route-table.js';
async function checkTargetProjectExists(target: RoutineProjectTarget, deps: RoutineHttpDeps): Promise<ApiError | null> {
  if (target.mode !== 'reuse' || !deps.projectExists) return null;
  const exists = await deps.projectExists({ projectId: target.projectId });
  return exists ? null : createApiError({ code: 'NOT_FOUND', message: `target project ${target.projectId} not found` });
}
function parseRoutineCreate(input: RouteInputContext): Result<RoutineCreateInput> {
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const generic = bodyRecord.value.job != null;
  for (const [key, parse] of ROUTINE_FIELD_PARSERS) {
    // Generic jobs keep legacy storage defaults without asking callers for project details.
    const legacyOnly = key === 'prompt' || key === 'target';
    if (bodyRecord.value[key] !== undefined || (generic && legacyOnly)) continue;
    const missing = parse(bodyRecord.value);
    if (!missing.ok) return missing;
  }
  const fields = parseRoutineFields({ body: bodyRecord.value });
  if (!fields.ok) return fields;
  return ok({ value: configuredRoutine(fields.value as RoutineCreateBody) });
}
/**
 * Host-configurable routine CRUD and run-history route builders.
 * Hosts supply trusted creator identity, localized errors, scheduling, storage and route paths.
 * Four read/run specs provide the common handler bodies; create/update/delete use the host-bound
 * builders so creator identity, expected revisions and delete-before-unschedule ordering survive.
 *
 * Run history is a separate persistence port from scheduler writes. A host bridges them when it
 * wants run-now's latest-run response to include the just-started run; otherwise `run` can be null.
 *
 * Ported from OD's routine routes; see the original extraction proposal at
 * ADS-memory/reports/proposals/PROP-http-route-packs-automation-routines-2026-07-21.md.
 */
import { parseIdParam } from './resource-request.js';
import { isNonArrayRecord } from '@jini-ai/core/records';
import { errorMessageOf } from '@jini-ai/core/primitives';
/**
 * @module routines
 *
 * Routine CRUD + run-history HTTP routes: `GET/POST /api/routines`, `GET/PATCH/DELETE
 * /api/routines/:id`, `POST /api/routines/:id/run`, `GET /api/routines/:id/runs`. Calls into the
 * `RoutineStore`/`RoutineService`-shaped ports `@jini-ai/daemon` ships (see that package's
 * `routines/` module — `routine-store.ts` for the CRUD+history port, `scheduler.ts` for the
 * scheduling engine) the same way `runs.ts` calls into `RunLifecycle` — no business logic lives
 * in this file itself.
 *
 * Ported from OD's `apps/daemon/src/routes/routine.ts` (348 lines, `refactor/web-memory-slice`
 * branch) per the decisions in `ADS-memory/reports/proposals/
 * PROP-http-route-packs-automation-routines-2026-07-21.md` (Finding 2). That proposal identified
 * two separable gaps blocking this route pack: (1) no scheduler existed anywhere in this repo —
 * closed by porting `routines.ts` into `packages/daemon/src/routines/scheduler.ts` this same pass;
 * (2) no `RoutineStore` persistence port existed for the CRUD side — closed by
 * `packages/daemon/src/routines/routine-store.ts`, designed the same way `EventLog` is designed.
 * This file is the third piece: the actual HTTP routes, now that both ports exist.
 *
 * **Confirmed bug fixed while porting** (per the proposal's own finding, not carried forward):
 * OD's `GET /api/routines/:id`, `DELETE /api/routines/:id`, and `GET /api/routines/:id/runs` (OD
 * source lines 236/268/292) had no try/catch, unlike every sibling handler in the same file. This
 * port does not reproduce that gap — but not via a per-route try/catch either: every route here
 * is mounted through `adapter.ts`'s `mountJsonRoute`, whose own top-level try/catch already wraps
 * every route's `parse`/`handle` invocation (the same mechanism `runs.ts`/`memory.ts` rely on),
 * so the bug is structurally impossible to reintroduce rather than merely patched at three call
 * sites.
 *
 * **Deliberately NOT ported** (see the proposal's Finding 1 and the "built-in template scoping"
 * decision it required a human call on):
 * - `GET /api/automation-templates` / `GET /api/automation-templates/:id` — these depend on
 *   `automation-templates.ts`, which is not ported (see below); none of the routine CRUD/run-now/
 *   run-history routes below need it to function.
 * - `POST /api/routines/:id/runs/:runId/crystallize` — depends on `ingestAutomationSource`
 *   (`automation-ingestions.ts`), explicitly scoped by the proposal as "a dedicated follow-up
 *   task the same size and shape as `@jini-ai/memory`'s own original port," not attempted here.
 * - `automation-templates.ts` itself, including its CRUD-adjacent lookup machinery: the decision
 *   already made for this pass is to ship **zero built-in automation templates** (matching this
 *   repo's established precedent of keeping product-authored content host-owned — `@jini-ai/memory`'s
 *   prompt-composition, `@jini-ai/deploy`'s config-path resolution, etc.) and, since no route in this
 *   file needs any part of that module to function, none of it — content or generic shape — is
 *   ported this pass.
 * - `automation-proposals.ts` / `automation-ingestions.ts` — untouched, per the proposal's Finding
 *   1 explicit scoping and this task's brief.
 *
 * **Design note — why `POST /api/routines/:id/run`'s `run` field can be `null` even on success**:
 * `RoutineStore` deliberately does not record runs (see `routine-store.ts`'s module doc: run
 * *writing* stays the scheduler's own separately-injected `RoutinePersistence` concern, matching
 * OD's own architectural split between the two). This route calls `store.getLatestRun(id)` after
 * `scheduler.runNow(id)` resolves — accurate only if a host has bridged the scheduler's
 * `RoutinePersistence.insertRun`/`updateRun` writes into the same store instance (documented,
 * host-level integration wiring, out of this port's scope, the same way `runs.ts`'s `onStarted`
 * driver is host-supplied). `projectId`/`conversationId`/`agentRunId` on the response always
 * reflect the real, just-started run regardless of that wiring, since those come directly from
 * `scheduler.runNow`'s own return value.
 */
import {
  validateSchedule,
  validateTarget,
  RoutineActiveError,
  type Routine,
  type RoutineContextSelection,
  type RoutineCreateInput,
  type RoutineMissedRun,
  type RoutineProjectTarget,
  type RoutineRun,
  type RoutineSchedule,
  type RoutineService,
  type RoutineStore,
  type RoutineUpdateInput,
} from '../index.js';
import { ToolInputError } from '@jini-ai/core';
import { pageFromArray, parseListPageRequest } from '@jini-ai/core/list-page';
import { RoutineJobError } from '../routines/handlers.js';
import { publicRoutineRefs } from '../routines/delivery.js';
import { toRunSummary } from '../routines/commands.js';
import type { RoutineRunHandlerStart } from '../routines/types.js';
import { parseJobFields, configuredRoutine, withRoutineWarnings, assertRoutineResume } from '../routines/job-configuration.js';
import { createApiError, type ApiError } from '@jini-ai/protocol';
import { ClientFacingError, defineJsonRoute, validationError, err, ok, type Result, type RouteInputContext } from '@jini-ai/core/contracts/server';

/** The 404 message for an unknown routine id. */
const ROUTINE_NOT_FOUND_MESSAGE = 'routine not found';

/** The scheduler surface these routes need — a structural subset of `RoutineService`, matching OD's own `RoutineRoutesService` narrowing (`Pick<RoutineService, 'nextRunAt' | 'rescheduleOne' | 'runNow' | 'unschedule'>`). Wiring a real `RoutineService` in satisfies this with zero adapter code. */
type RoutineRouteStart = Omit<RoutineRunHandlerStart, 'projectId' | 'conversationId' | 'agentRunId'> & {
  projectId?: string | undefined;
  conversationId?: string | undefined;
  agentRunId?: string | undefined;
};

export type RoutineScheduler = Pick<RoutineService, 'nextRunAt' | 'rescheduleOne' | 'unschedule'> &
  Partial<Pick<RoutineService, 'listHandlers' | 'describeRun' | 'jobHandler' | 'validateJob' | 'cancelRun'>> & {
    runNow(required: { routineId: string }): Promise<RoutineRouteStart>;
  };

/** Overlays the scheduler's live `nextRunAt` onto a routine fetched from the store — `RoutineStore` itself has no scheduler knowledge (see `routine-store.ts`'s module doc), matching OD's own `routineFromDb` two-step (fetch, then overlay `routineService.nextRunAt`). */
function attachNextRunAt(routine: Routine, scheduler: Pick<RoutineScheduler, 'nextRunAt'>): Routine {
  return { ...routine, nextRunAt: scheduler.nextRunAt({ routineId: routine.id })?.getTime() ?? routine.nextRunAt };
}

function parseNonEmptyString(value: unknown, field: string): Result<string> {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return err({ error: validationError({ message: `${field} is required` }, { issues: [{ path: field, message: 'required non-empty string' }] }) });
  }
  return ok({ value: value.trim() });
}

/** Present-but-non-string/empty is rejected; absent (`undefined`) or explicit `null` are both accepted (clearing the field on update). */
function parseOptionalNullableString(body: Record<string, unknown>, field: string): Result<string | null | undefined> {
  const value = body[field];
  if (value === undefined) return ok({ value: undefined });
  if (value === null) return ok({ value: null });
  if (typeof value !== 'string' || value.trim().length === 0) {
    return err({ error: validationError({ message: `${field} must be a non-empty string or null when provided` }) });
  }
  return ok({ value });
}

/** Validates a schedule a person is creating or editing, so `now` is passed: a `once` time already past is refused. */
function parseSchedule(value: unknown): Result<RoutineSchedule> {
  try {
    validateSchedule({ schedule: value as RoutineSchedule }, { now: new Date() });
  } catch (error) {
    return err({ error: validationError({ message: errorMessageOf({ error }) }) });
  }
  return ok({ value: value as RoutineSchedule });
}

function parseTarget(value: unknown): Result<RoutineProjectTarget> {
  try {
    validateTarget({ target: value as RoutineProjectTarget });
  } catch (error) {
    return err({ error: validationError({ message: errorMessageOf({ error }) }) });
  }
  return ok({ value: value as RoutineProjectTarget });
}

/** Validates and de-duplicates one `context.*` array field, trimming entries and dropping blanks — mirrors OD's `cleanStringList`. */
function cleanStringList(value: unknown, field: string): Result<string[]> {
  if (!Array.isArray(value)) return err({ error: validationError({ message: `${field} must be an array` }) });
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') return err({ error: validationError({ message: `${field} must contain strings` }) });
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return ok({ value: out });
}

const CONTEXT_FIELDS = ['skillIds', 'pluginIds', 'mcpServerIds', 'connectorIds'] as const;

/** Mirrors OD's `normalizeRoutineContext`: an explicitly-empty array for a field is dropped entirely (not kept as `[]`) so a routine's stored context only ever carries fields that actually scope something. */
function parseContextSelection(value: unknown): Result<RoutineContextSelection> {
  if (value === undefined || value === null) return ok({ value: {} });
  const contextRecord = { value };
  if (!isNonArrayRecord(contextRecord)) return err({ error: validationError({ message: 'context must be an object' }) });
  const context: RoutineContextSelection = {};
  for (const field of CONTEXT_FIELDS) {
    const raw = contextRecord.value[field];
    if (raw === undefined) continue;
    const cleaned = cleanStringList(raw, `context.${field}`);
    if (!cleaned.ok) return cleaned;
    if (cleaned.value.length > 0) context[field] = cleaned.value;
  }
  return ok({ value: context });
}

/** Table order is the validation order shared by create and update: the first failing field is the one a caller sees. */
const ROUTINE_FIELD_PARSERS: ReadonlyArray<readonly [keyof RoutineCreateInput, (body: Record<string, unknown>) => Result<unknown>]> = [
  ['name', (body) => parseNonEmptyString(body.name, 'name')],
  ['prompt', (body) => parseNonEmptyString(body.prompt, 'prompt')],
  ['schedule', (body) => parseSchedule(body.schedule)],
  ['target', (body) => parseTarget(body.target)],
  ['skillId', (body) => parseOptionalNullableString(body, 'skillId')],
  ['agentId', (body) => parseOptionalNullableString(body, 'agentId')],
  ['model', (body) => { const parsed = parseOptionalNullableString(body, 'model');
    return parsed.ok && parsed.value && parsed.value.length > 200 ? err({ error: validationError({ message: 'model must be at most 200 characters' }) }) : parsed; }],
  ['context', (body) => parseContextSelection(body.context)],
  ['enabled', (body) => readOptionalBoolean({ body, key: 'enabled' })],
  ['missedRun', (body) => parseMissedRun(body.missedRun)],
];

const MISSED_RUN_VALUES: readonly unknown[] = ['catch-up-one', 'skip'] satisfies RoutineMissedRun[];

/** `missedRun` is optional; when given it must be one of the two settings. */
function parseMissedRun(value: unknown): Result<RoutineMissedRun | undefined> {
  if (value === undefined || MISSED_RUN_VALUES.includes(value)) return ok({ value: value as RoutineMissedRun | undefined });
  return err({ error: validationError({ message: "missedRun must be 'catch-up-one' or 'skip' when provided" }) });
}

/**
 * Parses supplied routine fields in table order, omitting values that parse to `undefined`.
 * Create checks missing required fields afterward; update keeps absent fields out of its patch.
 */
function parseRoutineFields({ body }: { body: Record<string, unknown> }): Result<Record<string, unknown>> {
  // `RoutineCreateInput`/`RoutineUpdateInput`'s fields are `readonly` (an immutable port-input
  // contract) — built here as a mutable local shape field-by-field, then handed back as that
  // readonly type, which is a safe widening (mutable -> readonly), not the reverse.
  const fields: Record<string, unknown> = {};
  for (const [key, parse] of ROUTINE_FIELD_PARSERS) {
    if (body[key] === undefined) continue;
    const parsed = parse(body);
    if (!parsed.ok) return parsed;
    if (parsed.value !== undefined) fields[key] = parsed.value;
  }
  const jobs = parseJobFields(body);
  return jobs.ok ? ok({ value: { ...fields, ...jobs.value } }) : jobs;
}

interface RoutineUpdateRequest {
  readonly id: string;
  readonly patch: RoutineUpdateInput;
}

function parseRoutineUpdate(input: RouteInputContext): Result<RoutineUpdateRequest> {
  const idResult = parseIdParam(input);
  if (!idResult.ok) return idResult;
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  // A provided `skillId`/`agentId` parses to a string or `null` (never `undefined`), so an explicit
  // `null` reaches the patch and clears the field.
  const patch = parseRoutineFields({ body: bodyRecord.value });
  if (!patch.ok) return patch;
  return ok({ value: { id: idResult.value, patch: patch.value as RoutineUpdateInput } });
}

interface RoutineRunsQuery {
  readonly id: string;
  readonly limit: number;
  readonly cursor: string | null;
}

function parseRoutineRunsQuery(input: RouteInputContext): Result<RoutineRunsQuery> {
  const idResult = parseIdParam(input);
  if (!idResult.ok) return idResult;
  const raw = input.query.limit;
  const rawValue = Array.isArray(raw) ? raw[0] : raw;
  // Retains OD's ceiling/floor and fallback for NaN/0/absent. Unlike its `|| 20` expression,
  // explicitly fall back for negatives too: a truthy negative must not defeat the documented default.
  const parsed = Number(rawValue);
  const numeric = parsed > 0 ? parsed : 20;
  const limit = Math.min(100, Math.max(1, numeric));
  const rawCursor = Array.isArray(input.query.cursor) ? input.query.cursor[0] : input.query.cursor;
  if (rawCursor !== undefined && (typeof rawCursor !== 'string' || rawCursor.length === 0)) {
    return err({ error: validationError({ message: 'cursor must be a non-empty string' }) });
  }
  return ok({ value: { id: idResult.value, limit, cursor: rawCursor ?? null } });
}

// ---------------------------------------------------------------------------
// GET /api/routines, POST /api/routines
// ---------------------------------------------------------------------------

export interface RoutineListResponse {
  readonly routines: readonly Routine[];
  readonly nextCursor?: string | null;
}

type RoutineListFilters = NonNullable<Parameters<RoutineStore['list']>[0]>;
interface RoutineListQuery {
  filters: RoutineListFilters;
  page?: ReturnType<typeof parseListPageRequest>;
}
type RoutineListDeps = {
  store: Pick<RoutineStore, 'list'>;
  scheduler: Pick<RoutineScheduler, 'nextRunAt' | 'describeRun'>;
  tenant?: string | null;
};

function parseRoutineFilters({ kind, enabled }: RouteInputContext['query']): Result<RoutineListFilters> {
  // A filter has a single meaning and must never silently broaden a query.
  if (kind !== undefined && (typeof kind !== 'string' || !kind.trim())) return err({ error: validationError({ message: 'kind must be a non-empty string' }) });
  if (enabled !== undefined && enabled !== 'true' && enabled !== 'false') return err({ error: validationError({ message: 'enabled must be true or false' }) });
  return ok({ value: { ...(kind === undefined ? {} : { kind }), ...(enabled === undefined ? {} : { enabled: enabled === 'true' }) } });
}

function parseRoutineList({ query }: RouteInputContext): Result<RoutineListQuery | undefined> {
  const { kind, enabled, limit, cursor } = query;
  if ([kind, enabled, limit, cursor].every(value => value === undefined)) return ok({ value: undefined });
  const filters = parseRoutineFilters(query);
  if (!filters.ok) return filters;
  // No page request keeps the legacy list response.
  if (limit === undefined && cursor === undefined) return ok({ value: { filters: filters.value } });
  try {
    return ok({ value: { filters: filters.value, page: parseListPageRequest({ value: { limit, cursor } }) } });
  } catch (error) { return invalidListInput(error); }
}

function invalidListInput(error: unknown): RouteFailure {
  // Cursor decoders already provide caller-safe input copy.
  if (error instanceof ToolInputError) return err({ error: validationError({ message: error.message }) });
  throw error;
}

async function describeRoutine(routine: Routine, scheduler: RoutineListDeps['scheduler']): Promise<Routine> {
  const row = attachNextRunAt(routine, scheduler);
  // Old hosts and rows have no handler run description.
  if (!row.job || !row.lastRun || !scheduler.describeRun) return row;
  const run = toRunSummary({ run: row.lastRun as Readonly<Record<string, unknown>> });
  const description = await scheduler.describeRun({ kind: row.job.kind, run });
  return description ? { ...row, lastRun: { ...row.lastRun as object, description } } : row;
}

async function handleRoutineList({ input, deps }: { input: RoutineListQuery | undefined; deps: RoutineListDeps }): Promise<Result<RoutineListResponse>> {
  const filters = deps.tenant === undefined ? input?.filters : { ...input?.filters, tenant: deps.tenant };
  const routines = await deps.store.list(filters);
  // Existing list callers receive all rows, while paged clients use a stable creation-order cursor.
  if (!input?.page) return ok({ value: { routines: await Promise.all(routines.map(row => describeRoutine(row, deps.scheduler))) } });
  try {
    const page = pageFromArray({ rows: routines, ...input.page, positionOf: row => [-row.createdAt, row.id], shape: ['number', 'string'] });
    return ok({ value: { routines: await Promise.all(page.items.map(row => describeRoutine(row, deps.scheduler))), nextCursor: page.nextCursor } });
  } catch (error) { return invalidListInput(error); }
}

export const routineListRoute = defineJsonRoute<RoutineListQuery | undefined, RoutineListResponse, RoutineListDeps>({
  method: 'get', path: '/api/routines', parse: parseRoutineList, handle: handleRoutineList,
});

export interface RoutineResponse {
  readonly routine: Routine;
}

// ---------------------------------------------------------------------------
// GET/PATCH/DELETE /api/routines/:id
// ---------------------------------------------------------------------------

export const routineGetRoute = defineJsonRoute<string, RoutineResponse, { store: Pick<RoutineStore, 'get'>; scheduler: Pick<RoutineScheduler, 'nextRunAt'> }>({
  method: 'get', path: '/api/routines/:id', parse: parseIdParam, handle: async ({ input: id, deps }) => {
    const routine = await deps.store.get({ id });
    return routine === null
      ? err({ error: createApiError({ code: 'NOT_FOUND', message: ROUTINE_NOT_FOUND_MESSAGE }) })
      : ok({ value: { routine: attachNextRunAt(routine, deps.scheduler) } });
  }
});

export interface RoutineDeleteResponse {
  readonly ok: true;
}

// ---------------------------------------------------------------------------
// POST /api/routines/:id/run
// ---------------------------------------------------------------------------

export interface RoutineRunNowResponse {
  readonly routine: Routine | null;
  readonly run: RoutineRun | null;
  readonly runId?: string;
  readonly projectId?: string;
  readonly conversationId?: string;
  readonly agentRunId?: string;
}

export const routineRunNowRoute = defineJsonRoute<string, RoutineRunNowResponse, { store: Pick<RoutineStore, 'get' | 'getLatestRun'>; scheduler: Pick<RoutineScheduler, 'runNow' | 'nextRunAt'> }>({
  method: 'post', path: '/api/routines/:id/run', parse: parseIdParam, handle: async ({ input: id, deps }) => {
    const existing = await deps.store.get({ id });
    if (existing === null) return err({ error: createApiError({ code: 'NOT_FOUND', message: ROUTINE_NOT_FOUND_MESSAGE }) });
    const start = await startRoutineNow(deps.scheduler, id);
    if (!start.ok) return start;
    const started = start.value;
    const [routine, latest] = await Promise.all([deps.store.get({ id }), deps.store.getLatestRun({ routineId: id })]);
    return ok({ value: {
      routine: routine ? attachNextRunAt(routine, deps.scheduler) : null,
      ...startedRunResponse(existing, started, latest),
    } });
  }
}, { requireSameOrigin: true, successStatus: 202 });

async function startRoutineNow(scheduler: Pick<RoutineScheduler, 'runNow'>, routineId: string): Promise<Result<RoutineRouteStart>> {
  try { return ok({ value: await scheduler.runNow({ routineId }) }); }
  catch (error) {
    // Job errors are already safe for callers and preserve the scheduler's diagnostic code.
    if (!(error instanceof RoutineJobError)) throw error;
    return err({ error: { code: 'CONFLICT', message: error.message, details: { reason: error.code } } });
  }
}

function startedRunResponse(routine: Routine, started: RoutineRouteStart, latest: RoutineRun | null): Omit<RoutineRunNowResponse, 'routine'> {
  // A generic start supplies its own identity even if history lives behind a separate store.
  const runId = routine.job ? started.runId ?? latest?.id : undefined;
  const run = runId === undefined || latest?.id === runId ? latest : null;
  return {
    run: run ? publicRun(run, routine) : null,
    ...(runId === undefined ? {} : { runId }),
    ...(!routine.job ? legacyRunIds(started) : {}),
  };
}

function legacyRunIds({ projectId, conversationId, agentRunId }: RoutineRouteStart) {
  return {
    ...(projectId === undefined ? {} : { projectId }),
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(agentRunId === undefined ? {} : { agentRunId }),
  };
}

// ---------------------------------------------------------------------------
// GET /api/routines/:id/runs
// ---------------------------------------------------------------------------

function publicRun(input: RoutineRun, routine: Routine): RoutineRun {
  const { refs, sequence, ...run } = input;
  const visible = publicRoutineRefs(refs);
  // Legacy agent-prompt run payloads retain their original shape.
  return {
    ...run, ...(routine.job && sequence !== undefined ? { sequence } : {}),
    ...(visible ? { refs: visible } : {}),
  };
}

export interface RoutineRunsResponse {
  readonly runs: readonly RoutineRun[];
  /** Opaque cursor for the next (older) page, or `null` on the last page. */
  readonly nextCursor: string | null;
}

export const routineRunsListRoute = defineJsonRoute<RoutineRunsQuery, RoutineRunsResponse, { store: Pick<RoutineStore, 'get' | 'listRuns'>; scheduler?: Pick<RoutineScheduler, 'describeRun'> }>({
  method: 'get', path: '/api/routines/:id/runs', parse: parseRoutineRunsQuery, handle: async ({ input: { id, limit, cursor }, deps }) => {
    const existing = await deps.store.get({ id });
    if (existing === null) return err({ error: createApiError({ code: 'NOT_FOUND', message: ROUTINE_NOT_FOUND_MESSAGE }) });
    try {
      const page = await deps.store.listRuns({ routineId: id }, { cursor, limit });
      const runs = await Promise.all(page.items.map(async run => {
        const description = existing.job && await deps.scheduler?.describeRun?.({ kind: existing.job.kind, run: toRunSummary({ run }) });
        const visible = publicRun(run, existing);
        return description ? { ...visible, description } : visible;
      }));
      return ok({ value: { runs, nextCursor: page.nextCursor } });
    } catch (error) {
      if (error instanceof ToolInputError) {
        // `ToolInputError` text is Jini's own plain-words input refusal (an invalid cursor), meant for the caller.
        const refusal = validationError({ message: error.message });
        return err({ error: refusal });
      }
      throw error;
    }
  }
});

type RouteCopy = Readonly<Record<string, string>>;
type RouteFailure = Result<never>;

function sqliteFailure(error: unknown, copy: RouteCopy): RouteFailure | null {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code !== 'SQLITE_BUSY' && code !== 'SQLITE_FULL') return null;
  const reason = code === 'SQLITE_BUSY' ? 'ROUTINES_BUSY' : 'ROUTINES_DISK_FULL';
  return err({ error: { code: code === 'SQLITE_BUSY' ? 'SERVICE_UNAVAILABLE' : 'INSUFFICIENT_STORAGE', message: copy[reason] ?? 'Routine storage is unavailable', details: { reason } } });
}

type RoutineRouteReporter = { reporter?: Pick<ErrorReporter, 'record'> | undefined };
type RoutineFailureOptions = RoutineRouteReporter & { mapActive?: boolean };

function clientFacingFailure(error: unknown, copy: RouteCopy, mapActive: boolean): RouteFailure | null {
  if (error instanceof ClientFacingError) {
    const reason = (error.apiError.details as { reason?: string } | undefined)?.reason;
    // The host-localized copy for this reason, else the typed error's own caller-safe message (never recorded).
    const localized = reason !== undefined && Object.hasOwn(copy, reason) ? copy[reason] : undefined;
    return err({ error: localized === undefined ? error.apiError : { ...error.apiError, message: localized } });
  }
  if (mapActive && error instanceof RoutineActiveError) return err({ error: { code: 'CONFLICT', message: copy.ROUTINE_RUN_ACTIVE ?? 'Routine already has an active run', details: { reason: 'ROUTINE_RUN_ACTIVE' } } });
  return null;
}

/** Shared catch-block mapping for every routine route: client-facing errors and SQLite busy/full become wire errors; anything else is rethrown. `mapActive` is set only by run-now, the one route that can surface `RoutineActiveError`. */
function mapRoutineError(error: unknown, copy: RouteCopy, { mapActive = false, reporter }: RoutineFailureOptions = {}): RouteFailure {
  const refusal = clientFacingFailure(error, copy, mapActive);
  if (refusal) return refusal;
  const mapped = sqliteFailure(error, copy);
  if (!mapped || mapped.ok) throw error;
  // Storage busy/full is an infrastructure fault: fixed copy plus an incident reference.
  const message = recordFailureCopy({ error, message: mapped.error.message, operation: 'routines.route', step: 'Read or change routine' }, { reporter });
  return err({ error: { ...mapped.error, message } });
}

function routineNotFound(copy: RouteCopy) {
  return err({ error: { code: 'NOT_FOUND', message: copy.ROUTINE_NOT_FOUND ?? ROUTINE_NOT_FOUND_MESSAGE, details: { reason: 'ROUTINE_NOT_FOUND' } } });
}

/** Runs a spec's own handler, relocalizing its NOT_FOUND and mapping thrown errors through `mapRoutineError`. */
async function handleWithRoutineErrors<T>(run: () => Result<T> | Promise<Result<T>>, copy: RouteCopy, options: RoutineFailureOptions = {}): Promise<Result<T>> {
  try {
    const result = await run();
    if (result.ok || result.error.code !== 'NOT_FOUND') return result;
    return routineNotFound(copy);
  } catch (error) {
    return mapRoutineError(error, copy, options);
  }
}

type RoutePathCopy = { path: string; copy: RouteCopy };

export function createRoutineListRoute({ path, copy }: RoutePathCopy, _optional = {}) {
  return defineJsonRoute({ ...routineListRoute, path, handle: (required: Parameters<typeof routineListRoute.handle>[0], { reporter } = {}) =>
    handleWithRoutineErrors(() => routineListRoute.handle(required), copy, { reporter }) });
}
export function createRoutineGetRoute({ path, copy }: RoutePathCopy, _optional = {}) {
  return defineJsonRoute({ ...routineGetRoute, path, handle: (required: Parameters<typeof routineGetRoute.handle>[0], { reporter } = {}) =>
    handleWithRoutineErrors(() => routineGetRoute.handle(required), copy, { reporter }) });
}
export function createRoutineRunNowRoute({ path, copy }: RoutePathCopy, _optional = {}) {
  return defineJsonRoute({ ...routineRunNowRoute, path, handle: (required: Parameters<typeof routineRunNowRoute.handle>[0], { reporter } = {}) =>
    handleWithRoutineErrors(() => routineRunNowRoute.handle(required), copy, { mapActive: true, reporter }) });
}
export function createRoutineRunsRoute({ path, copy }: RoutePathCopy, _optional = {}) {
  return defineJsonRoute({ ...routineRunsListRoute, path, handle: (required: Parameters<typeof routineRunsListRoute.handle>[0], { reporter } = {}) =>
    handleWithRoutineErrors(() => routineRunsListRoute.handle(required), copy, { reporter }) });
}

type RoutineCreateBody = Omit<RoutineCreateInput, 'target'> & { target?: RoutineProjectTarget };
type RoutineCreateDeps = { store: Pick<RoutineStore, 'create'>; scheduler: Pick<RoutineScheduler, 'rescheduleOne' | 'nextRunAt' | 'jobHandler' | 'validateJob'>;
  tenant?: string | null;
  defaults?: { target: RoutineProjectTarget }; resolveCreator(required: { context: unknown }, optional: Record<string, never>): string | null | Promise<string | null> };

function preserveJobError(error: ApiError) {
  const reason = (error.details as { reason?: string } | undefined)?.reason;
  return reason === 'ROUTINE_JOB_CONFIG_INVALID' || error.code === 'ROUTINE_SPEND_CAP_REQUIRED'
    ? err({ error }) : invalidSchedule(error);
}

function invalidSchedule(error: ApiError) {
  return err({ error: { ...error, details: { reason: 'INVALID_SCHEDULE' } } });
}

function parseCreateBody(raw: RouteInputContext): Result<RoutineCreateBody> {
  const bodyRecord = { value: raw.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const body = bodyRecord.value;
  const fields = parseRoutineFields({ body });
  if (!fields.ok) return preserveJobError(fields.error);
  const name = parseNonEmptyString(fields.value.name, 'name');
  if (!name.ok) return name;
  const prompt = requireLegacyPrompt(fields.value);
  if (!prompt.ok) return prompt;
  // Use the same schedule validator for a missing schedule so callers get the legacy reason.
  if (body.schedule === undefined) {
    const schedule = parseSchedule(undefined);
    if (!schedule.ok) return invalidSchedule(schedule.error);
  }
  return ok({ value: fields.value as RoutineCreateBody });
}

function requireLegacyPrompt(fields: Record<string, unknown>): Result<string | undefined> {
  // A generic job carries its own prompt, where relevant.
  return fields.job == null ? parseNonEmptyString(fields.prompt, 'prompt') : ok({ value: undefined });
}

async function handleCreate({ input, deps, context }: { input: RoutineCreateBody; deps: RoutineCreateDeps; context?: unknown }, copy: RouteCopy) {
  const creatorId = await deps.resolveCreator({ context }, {});
  if (creatorId === null) return err({ error: { code: 'UNAUTHORIZED', message: copy.UNAUTHORIZED ?? 'A trusted creator is required' } });
  const target = input.target ?? deps.defaults?.target;
  if (!target && !input.job) return err({ error: validationError({ message: 'target is required' }) });
  const draft = configuredRoutine({ ...input, ...(target === undefined ? {} : { target }) });
  const routine = await deps.store.create(withRoutineWarnings(draft, deps.scheduler), {
    creatorId, ...(deps.tenant === undefined ? {} : { tenant: deps.tenant }),
  });
  deps.scheduler.rescheduleOne({ routineId: routine.id });
  return ok({ value: { routine: attachNextRunAt(routine, deps.scheduler) } });
}

export function createRoutineCreateRoute({ path, copy }: RoutePathCopy, _optional = {}) {
  return defineJsonRoute<RoutineCreateBody, RoutineResponse, RoutineCreateDeps, unknown>({
    method: 'post', path, parse: parseCreateBody,
    handle: async (required, { reporter } = {}) => {
      try { return await handleCreate(required, copy); } catch (error) { return mapRoutineError(error, copy, { reporter }); }
    },
  }, { requireSameOrigin: true, successStatus: 201 });
}

type RoutineUpdateBody = RoutineUpdateRequest & { expectedRevision?: number };

function parseUpdateBody(raw: RouteInputContext): Result<RoutineUpdateBody> {
  const parsed = parseRoutineUpdate(raw); if (!parsed.ok) return preserveJobError(parsed.error);
  const revision = (raw.body as Record<string, unknown>).expectedRevision;
  if (revision !== undefined && (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)) return err({ error: validationError({ message: 'expectedRevision must be a positive safe integer' }) });
  return ok({ value: { ...parsed.value, ...(revision === undefined ? {} : { expectedRevision: revision }) } });
}

function revisionOption(expectedRevision: number | undefined): { expectedRevision?: number } {
  return expectedRevision === undefined ? {} : { expectedRevision };
}

export function createRoutineUpdateRoute({ path, copy }: RoutePathCopy, _optional = {}) {
  return defineJsonRoute<RoutineUpdateBody, RoutineResponse,
    { store: Pick<RoutineStore, 'update'> & Partial<Pick<RoutineStore, 'get'>>; scheduler: Pick<RoutineScheduler, 'rescheduleOne' | 'nextRunAt' | 'jobHandler' | 'validateJob'> }>({
    method: 'patch', path, parse: parseUpdateBody,
    handle: async ({ input: { id, patch, expectedRevision }, deps }, { reporter } = {}) => {
      try {
        const routine = await updateConfiguredRoutine({ id, patch, deps, expectedRevision });
        if (!routine) return routineNotFound(copy);
        deps.scheduler.rescheduleOne({ routineId: id }); return ok({ value: { routine: attachNextRunAt(routine, deps.scheduler) } });
      } catch (error) { return mapRoutineError(error, copy, { reporter }); }
    },
  }, { requireSameOrigin: true });
}

function parseDeleteQuery(raw: RouteInputContext): Result<{ id: string; expectedRevision?: number }> {
  const id = parseIdParam(raw); if (!id.ok) return id;
  const value = raw.query.revision;
  if (value === undefined) return ok({ value: { id: id.value } });
  const revision = Number(value);
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value) || !Number.isSafeInteger(revision) || revision < 1) return err({ error: validationError({ message: 'revision must be a positive safe integer' }) });
  return ok({ value: { id: id.value, expectedRevision: revision } });
}

export function createRoutineDeleteRoute({ path, copy }: RoutePathCopy, _optional = {}) {
  return defineJsonRoute<{ id: string; expectedRevision?: number }, RoutineDeleteResponse,
    { store: Pick<RoutineStore, 'delete'>; scheduler: Pick<RoutineScheduler, 'unschedule'> }>({
    method: 'delete', path, parse: parseDeleteQuery,
    handle: async ({ input: { id, expectedRevision }, deps }, { reporter } = {}) => {
      try {
        const removed = await deps.store.delete({ id }, revisionOption(expectedRevision));
        if (!removed) return routineNotFound(copy);
        deps.scheduler.unschedule({ routineId: id }); return ok({ value: { ok: true } });
      } catch (error) { return mapRoutineError(error, copy, { reporter }); }
    },
  }, { requireSameOrigin: true });
}

export interface RoutineHttpDeps {
  readonly store: RoutineStore;
  readonly scheduler: RoutineScheduler;
  readonly tenant?: string | null;
  /** Validates a `target: {mode: 'reuse', projectId}`'s `projectId` before create/update accept it. Omit to skip existence-checking entirely — see this module's doc comment. */
  readonly projectExists?: ({ projectId }: { projectId: string }) => boolean | Promise<boolean>;
}

export const routineCreateRoute = defineJsonRoute<RoutineCreateInput, RoutineResponse, RoutineHttpDeps>({
  method: 'post', path: '/api/routines', parse: parseRoutineCreate, handle: async ({ input, deps }) => {
    const targetError = await checkTargetProjectExists(input.target, deps);
    if (targetError) return err({ error: targetError });
    const routine = await deps.store.create(withRoutineWarnings(input, deps.scheduler), deps.tenant === undefined ? undefined : { tenant: deps.tenant });
    deps.scheduler.rescheduleOne({ routineId: routine.id });
    return ok({ value: { routine: attachNextRunAt(routine, deps.scheduler) } });
  }
}, { requireSameOrigin: true, successStatus: 201 });

export const routineUpdateRoute = defineJsonRoute<RoutineUpdateRequest, RoutineResponse, RoutineHttpDeps>({
  method: 'patch', path: '/api/routines/:id', parse: parseRoutineUpdate, handle: async ({ input: { id, patch }, deps }) => {
    if (patch.target !== undefined) {
      const targetError = await checkTargetProjectExists(patch.target, deps);
      if (targetError) return err({ error: targetError });
    }
    const routine = await updateConfiguredRoutine({ id, patch, deps });
    if (routine === null) return err({ error: createApiError({ code: 'NOT_FOUND', message: ROUTINE_NOT_FOUND_MESSAGE }) });
    deps.scheduler.rescheduleOne({ routineId: id });
    return ok({ value: { routine: attachNextRunAt(routine, deps.scheduler) } });
  }
}, { requireSameOrigin: true });

export const routineDeleteRoute = defineJsonRoute<string, RoutineDeleteResponse, { store: Pick<RoutineStore, 'delete'>; scheduler: Pick<RoutineScheduler, 'unschedule'> }>({
  method: 'delete', path: '/api/routines/:id', parse: parseIdParam, handle: async ({ input: id, deps }) => {
    deps.scheduler.unschedule({ routineId: id });
    const removed = await deps.store.delete({ id });
    return removed ? ok({ value: { ok: true } }) : err({ error: createApiError({ code: 'NOT_FOUND', message: ROUTINE_NOT_FOUND_MESSAGE }) });
  }
}, { requireSameOrigin: true });

type ConfiguredUpdateDeps = {
  store: Pick<RoutineStore, 'update'> & Partial<Pick<RoutineStore, 'get'>>;
  scheduler: Pick<RoutineScheduler, 'jobHandler' | 'validateJob'>;
};

function saveRoutinePatch(store: ConfiguredUpdateDeps['store'], id: string, patch: RoutineUpdateInput, revision?: number) {
  return revision === undefined ? store.update({ id, patch }) : store.update({ id, patch }, { expectedRevision: revision });
}

async function updateConfiguredRoutine({ id, patch, deps, expectedRevision }: {
  id: string; patch: RoutineUpdateInput; deps: ConfiguredUpdateDeps; expectedRevision?: number | undefined;
}): Promise<Routine | null> {
  // These fields influence validation or admission, so bind them to the revision inspected here.
  const configure = ['job', 'grants', 'spend'].some(key => Object.hasOwn(patch, key));
  if (!configure && patch.enabled !== true) return saveRoutinePatch(deps.store, id, patch, expectedRevision);
  const existing = await deps.store.get?.({ id });
  if (patch.enabled === true) assertRoutineResume(existing);
  // A removed handler can still be paused, resumed or renamed without revalidating its input.
  const warnings = configure ? withRoutineWarnings({ ...existing, ...patch }, deps.scheduler, { validateInput: Object.hasOwn(patch, 'job') }).warnings : undefined;
  const update = warnings === undefined ? patch : { ...patch, warnings };
  return saveRoutinePatch(deps.store, id, update, expectedRevision ?? existing?.revision);
}

type SetEnabledDeps = { store: Pick<RoutineStore, 'get' | 'setEnabled'>; scheduler: Pick<RoutineScheduler, 'nextRunAt' | 'rescheduleOne' | 'unschedule'> };

function createRoutineSetEnabledRoute({ path, copy, enabled }: RoutePathCopy & { enabled: boolean }) {
  return defineJsonRoute<string, RoutineResponse, SetEnabledDeps>({
    method: 'post', path, parse: parseIdParam,
    handle: async ({ input: id, deps }, { reporter }: RoutineRouteReporter = {}) => {
      try {
        const current = await deps.store.get({ id });
        if (!current) return routineNotFound(copy);
        if (enabled) assertRoutineResume(current);
        const routine = await deps.store.setEnabled({ id, enabled }, revisionOption(current.revision));
        if (!routine) return routineNotFound(copy);
        if (enabled) deps.scheduler.rescheduleOne({ routineId: id });
        else deps.scheduler.unschedule({ routineId: id });
        return ok({ value: { routine: attachNextRunAt(routine, deps.scheduler) } });
      } catch (error) { return mapRoutineError(error, copy, { reporter }); }
    },
  }, { requireSameOrigin: true });
}

export function createRoutinePauseRoute(required: RoutePathCopy, _optional = {}) {
  return createRoutineSetEnabledRoute({ ...required, enabled: false });
}

export function createRoutineResumeRoute(required: RoutePathCopy, _optional = {}) {
  return createRoutineSetEnabledRoute({ ...required, enabled: true });
}

export function createRoutineHandlersRoute({ path }: RoutePathCopy, _optional = {}) {
  return defineJsonRoute<void, { handlers: ReturnType<RoutineService['listHandlers']> }, { scheduler: Pick<RoutineScheduler, 'listHandlers'> }>({
    method: 'get', path, parse: () => ok({ value: undefined }),
    handle: ({ deps }) => ok({ value: { handlers: deps.scheduler.listHandlers?.() ?? [] } }),
  });
}

function parseCancelRun(input: RouteInputContext): Result<{ routineId: string; runId: string }> {
  const id = parseIdParam(input);
  if (!id.ok) return id;
  const runId = parseNonEmptyString(input.params.runId, 'runId');
  return runId.ok ? ok({ value: { routineId: id.value, runId: runId.value } }) : runId;
}

export function createRoutineCancelRunRoute({ path, copy }: RoutePathCopy, _optional = {}) {
  return defineJsonRoute<{ routineId: string; runId: string }, { ok: true }, { scheduler: Pick<RoutineScheduler, 'cancelRun'> }>({
    method: 'post', path, parse: parseCancelRun,
    handle: async ({ input, deps }, { reporter }: RoutineRouteReporter = {}) => {
      try {
        if (await deps.scheduler.cancelRun?.(input)) return ok({ value: { ok: true } });
        const reason = 'ROUTINE_RUN_NOT_ACTIVE';
        return err({ error: { code: 'NOT_FOUND', message: copy[reason] ?? `${reason}: no active run "${input.runId}" for routine "${input.routineId}"`, details: { reason } } });
      } catch (error) { return mapRoutineError(error, copy, { reporter }); }
    },
  }, { requireSameOrigin: true });
}

export const routinePauseRoute = createRoutinePauseRoute({ path: '/api/routines/:id/pause', copy: {} });
export const routineResumeRoute = createRoutineResumeRoute({ path: '/api/routines/:id/resume', copy: {} });
export const routineHandlersRoute = createRoutineHandlersRoute({ path: '/api/routines/handlers', copy: {} });
export const routineCancelRunRoute = createRoutineCancelRunRoute({ path: '/api/routines/:id/runs/:runId/cancel', copy: {} });

/** Every routine route as data; the four writes sit behind the same-origin gate their specs declare. */
export function routineRoutes({ deps, host }: { readonly deps: RoutineHttpDeps; readonly host: DaemonRouteHost }, _optional: Record<string, never> = {}): DaemonRoute[] {
  return [
    gatedJsonRoute({ spec: routineListRoute, deps, host }),
    gatedJsonRoute({ spec: routineCreateRoute, deps, host }),
    gatedJsonRoute({ spec: routineHandlersRoute, deps, host }),
    gatedJsonRoute({ spec: routineGetRoute, deps, host }),
    gatedJsonRoute({ spec: routineUpdateRoute, deps, host }),
    gatedJsonRoute({ spec: routineDeleteRoute, deps, host }),
    gatedJsonRoute({ spec: routineRunNowRoute, deps, host }),
    gatedJsonRoute({ spec: routineRunsListRoute, deps, host }),
    gatedJsonRoute({ spec: routinePauseRoute, deps, host }),
    gatedJsonRoute({ spec: routineResumeRoute, deps, host }),
    gatedJsonRoute({ spec: routineCancelRunRoute, deps, host }),
  ];
}
