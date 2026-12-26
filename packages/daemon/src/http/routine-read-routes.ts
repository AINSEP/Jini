import { errorMessageOf } from '@jini-ai/core/primitives';
import { ToolInputError } from '@jini-ai/core';
import { defineJsonRoute, err, ok, validationError, type Result, type RouteInputContext } from '@jini-ai/core/contracts/server';
import { pageFromArray, parseListPageRequest } from '@jini-ai/core/list-page';
import { createApiError } from '@jini-ai/protocol';
import { toRunSummary } from '../routines/commands.js';
import { publicRoutineRefs } from '../routines/delivery.js';
import { RoutineJobError } from '../routines/handlers.js';
import type { RoutineStore } from '../routines/routine-store.js';
import type { RoutineService } from '../routines/scheduler.js';
import type { Routine, RoutineRun, RoutineRunHandlerStart } from '../routines/types.js';
import { parseIdParam } from './resource-request.js';

/** The 404 message for an unknown routine id. */
export const ROUTINE_NOT_FOUND_MESSAGE = 'routine not found';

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
export function attachNextRunAt(routine: Routine, scheduler: Pick<RoutineScheduler, 'nextRunAt'>): Routine {
  return { ...routine, nextRunAt: scheduler.nextRunAt({ routineId: routine.id })?.getTime() ?? routine.nextRunAt };
}

export interface RoutineRunsQuery {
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
export interface RoutineListQuery {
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

function invalidListInput(error: unknown): Result<never> {
  // Cursor decoders already provide caller-safe input copy.
  if (error instanceof ToolInputError) {
    // The response returns the cursor decoder's authored validation message.
    return err({ error: validationError({ message: errorMessageOf({ error }) }) });
  }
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
    const page = pageFromArray({ rows: routines, ...input.page, positionOf: row => [-row.createdAt, row.id], shape: ['number', 'string'] }, { list: 'routines' });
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
    // The conflict response carries the authored job refusal and its code.
    return err({ error: { code: 'CONFLICT', message: errorMessageOf({ error }), details: { reason: error.code } } });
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
        const refusal = validationError({ message: errorMessageOf({ error }) });
        return err({ error: refusal });
      }
      throw error;
    }
  }
});
