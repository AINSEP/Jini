import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import { createSqliteRoutineStore, migrateJiniRoutines } from '../../routines/sql/routine-store.sqlite.js';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { RoutineActiveError } from '../../routines/routine-errors.js';
import {
  createInMemoryRoutineStore,
  validateSchedule,
  type Routine,
  type RoutineRun,
  type RoutineStore,
} from '../../index.js';
import {
  createRoutineCreateRoute,
  createRoutineListRoute,
  createRoutineGetRoute,
  createRoutineRunsRoute,
  createRoutineRunNowRoute,
  createRoutineUpdateRoute,
  createRoutineDeleteRoute,
  routineGetRoute,
  routineListRoute,
  routineRunNowRoute,
  routineRunsListRoute,
  routineUpdateRoute,
  type RoutineScheduler,
} from '../routines.js';

// `validateSchedule`/`validateTarget` (real @jini-ai/daemon logic, unmocked in every other test in this
// file via the wrapping vi.fn below) always throw genuine `Error` instances in practice — confirmed by
// reading their source. `parseSchedule`'s shared error converter fallback for a non-Error throw is therefore
// dead through any real input; this mock lets exactly one test prove that defensive branch works
// without weakening real validation for every other test (the wrapper delegates to the actual
// implementation by default).
vi.mock('../../index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../index.js')>();
  return { ...actual, validateSchedule: vi.fn(actual.validateSchedule) };
});

function validCreateBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Daily brief',
    prompt: 'Summarize the day',
    schedule: { kind: 'hourly', minute: 5 },
    target: { mode: 'create_each_run' },
    ...overrides,
  };
}

function makeScheduler(overrides: Partial<RoutineScheduler> = {}): RoutineScheduler {
  return {
    nextRunAt: vi.fn(() => null),
    rescheduleOne: vi.fn(),
    unschedule: vi.fn(),
    runNow: vi.fn(async () => ({
      projectId: 'project-1',
      conversationId: 'conversation-1',
      agentRunId: 'agent-run-1',
      completion: Promise.resolve({ status: 'succeeded' as const }),
    })),
    ...overrides,
  };
}

function makeDeps(overrides: Partial<{ store: RoutineStore; scheduler: RoutineScheduler }> = {}): { store: RoutineStore; scheduler: RoutineScheduler } {
  return { store: createInMemoryRoutineStore({}), scheduler: makeScheduler(), ...overrides };
}

// ---------------------------------------------------------------------------
// parse
// ---------------------------------------------------------------------------

describe('routineGetRoute.parse (parseRoutineId)', () => {
  it('accepts a non-empty id path parameter', () => {
    expect(routineGetRoute.parse({ body: {}, query: {}, params: { id: 'routine-1' } })).toEqual({
      ok: true,
      value: 'routine-1',
    });
  });

  it('rejects a missing id', () => {
    const result = routineGetRoute.parse({ body: {}, query: {}, params: {} });
    expect(result).toEqual({
      ok: false,
      error: { code: 'BAD_REQUEST', message: 'id must be a non-empty path parameter' },
    });
  });

  it('rejects an empty-string id', () => {
    expect(routineGetRoute.parse({ body: {}, query: {}, params: { id: '' } }).ok).toBe(false);
  });
});

describe('routineRunsListRoute.parse', () => {
  it('rejects a missing id', () => {
    expect(routineRunsListRoute.parse({ body: {}, query: {}, params: {} }).ok).toBe(false);
  });

  it('defaults limit to 20 when absent', () => {
    expect(routineRunsListRoute.parse({ body: {}, query: {}, params: { id: 'routine-1' } })).toEqual({
      ok: true,
      value: { id: 'routine-1', limit: 20, cursor: null },
    });
  });

  it('honors a valid limit within range', () => {
    expect(routineRunsListRoute.parse({ body: {}, query: { limit: '50' }, params: { id: 'routine-1' } })).toEqual({
      ok: true,
      value: { id: 'routine-1', limit: 50, cursor: null },
    });
  });

  it('clamps a limit above 100 down to 100', () => {
    expect(routineRunsListRoute.parse({ body: {}, query: { limit: '500' }, params: { id: 'routine-1' } })).toEqual({
      ok: true,
      value: { id: 'routine-1', limit: 100, cursor: null },
    });
  });

  it('falls back to the default (20) for zero or NaN', () => {
    // Zero and NaN retain the historical fallback; negatives now use the same documented default.
    expect(routineRunsListRoute.parse({ body: {}, query: { limit: '0' }, params: { id: 'routine-1' } })).toEqual({
      ok: true,
      value: { id: 'routine-1', limit: 20, cursor: null },
    });
    expect(routineRunsListRoute.parse({ body: {}, query: { limit: 'garbage' }, params: { id: 'routine-1' } })).toEqual(
      { ok: true, value: { id: 'routine-1', limit: 20, cursor: null } },
    );
  });

  it.each([{ limit: '-5' }, { limit: '-0.5' }, { limit: ['-5', '99'] }])('falls back to 20 for a negative limit ($limit)', ({ limit }) => {
    expect(routineRunsListRoute.parse({ body: {}, query: { limit }, params: { id: 'routine-1' } })).toEqual({
      ok: true,
      value: { id: 'routine-1', limit: 20, cursor: null },
    });
  });

  it('takes the first element when limit is a repeated query param (array)', () => {
    expect(
      routineRunsListRoute.parse({ body: {}, query: { limit: ['5', '99'] }, params: { id: 'routine-1' } }),
    ).toEqual({ ok: true, value: { id: 'routine-1', limit: 5, cursor: null } });
  });
});

// ---------------------------------------------------------------------------
// handle
// ---------------------------------------------------------------------------

describe('routineListRoute.handle', () => {
  it('returns an empty list for a fresh store', async () => {
    const deps = makeDeps();
    const result = await routineListRoute.handle({ input: undefined, deps });
    expect(result).toEqual({ ok: true, value: { routines: [] } });
  });

  it('overlays the scheduler\'s live nextRunAt onto every listed routine', async () => {
    const store = createInMemoryRoutineStore({});
    const routine = await store.create(validCreateBody() as any);
    const fireAt = new Date('2030-01-01T00:00:00Z');
    const scheduler = makeScheduler({ nextRunAt: vi.fn(() => fireAt) });
    const deps = makeDeps({ store, scheduler });

    const result = await routineListRoute.handle({ input: undefined, deps });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.routines).toHaveLength(1);
      expect(result.value.routines[0]!.nextRunAt).toBe(fireAt.getTime());
      expect(scheduler.nextRunAt).toHaveBeenCalledWith({ routineId: routine.id });
    }
  });

  it('reports nextRunAt: null when the scheduler has nothing scheduled for a routine', async () => {
    const store = createInMemoryRoutineStore({});
    await store.create(validCreateBody() as any);
    const deps = makeDeps({ store });
    const result = await routineListRoute.handle({ input: undefined, deps });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.routines[0]!.nextRunAt).toBeNull();
  });
});

describe('routineGetRoute.handle', () => {
  it('returns NOT_FOUND for an unknown id', async () => {
    const deps = makeDeps();
    const result = await routineGetRoute.handle({ input: 'missing', deps });
    expect(result).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'routine not found' } });
  });

  it('returns the routine with nextRunAt overlaid when found', async () => {
    const store = createInMemoryRoutineStore({});
    const routine = await store.create(validCreateBody() as any);
    const fireAt = new Date('2030-06-01T00:00:00Z');
    const deps = makeDeps({ store, scheduler: makeScheduler({ nextRunAt: vi.fn(() => fireAt) }) });
    const result = await routineGetRoute.handle({ input: routine.id, deps });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.routine.nextRunAt).toBe(fireAt.getTime());
  });
});

describe('routineRunNowRoute.handle', () => {
  it('returns NOT_FOUND for an unknown id without invoking the scheduler', async () => {
    const scheduler = makeScheduler();
    const deps = makeDeps({ scheduler });
    const result = await routineRunNowRoute.handle({ input: 'missing', deps });
    expect(result).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'routine not found' } });
    expect(scheduler.runNow).not.toHaveBeenCalled();
  });

  it('fires the routine and returns the started projectId/conversationId/agentRunId plus the refreshed routine', async () => {
    const store = createInMemoryRoutineStore({});
    const routine = await store.create(validCreateBody() as any);
    const scheduler = makeScheduler({
      runNow: vi.fn(async () => ({
        projectId: 'p-live',
        conversationId: 'c-live',
        agentRunId: 'a-live',
        completion: Promise.resolve({ status: 'succeeded' as const }),
      })),
    });
    const deps = makeDeps({ store, scheduler });
    const result = await routineRunNowRoute.handle({ input: routine.id, deps });
    expect(result).toEqual({
      ok: true,
      value: {
        routine: expect.objectContaining({ id: routine.id }),
        run: null, // no host bridge wired in this test — see module doc
        projectId: 'p-live',
        conversationId: 'c-live',
        agentRunId: 'a-live',
      },
    });
    expect(scheduler.runNow).toHaveBeenCalledWith({ routineId: routine.id });
  });

  it('reflects a run recorded via a host-bridged store (the documented integration seam)', async () => {
    const store = createInMemoryRoutineStore({});
    const routine = await store.create(validCreateBody() as any);
    const run: RoutineRun = {
      id: 'run-1',
      routineId: routine.id,
      trigger: 'manual',
      status: 'running',
      projectId: 'p-live',
      conversationId: 'c-live',
      agentRunId: 'a-live',
      startedAt: Date.now(),
      completedAt: null,
      summary: null,
      error: null,
      errorCode: null,
    };
    const scheduler = makeScheduler({
      runNow: vi.fn(async () => {
        // Simulate a host bridging RoutinePersistence.insertRun into the same store instance.
        store.recordRun({ run });
        return {
          projectId: run.projectId,
          conversationId: run.conversationId,
          agentRunId: run.agentRunId,
          completion: Promise.resolve({ status: 'succeeded' as const }),
        };
      }),
    });
    const deps = makeDeps({ store, scheduler });
    const result = await routineRunNowRoute.handle({ input: routine.id, deps });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.run).toEqual(run);
  });

  it('returns routine: null when the routine was deleted between the existence check and re-fetch', async () => {
    const store = createInMemoryRoutineStore({});
    const routine = await store.create(validCreateBody() as any);
    const scheduler = makeScheduler({
      runNow: vi.fn(async () => {
        await store.delete({ id: routine.id });
        return {
          projectId: 'p',
          conversationId: 'c',
          agentRunId: 'a',
          completion: Promise.resolve({ status: 'succeeded' as const }),
        };
      }),
    });
    const deps = makeDeps({ store, scheduler });
    const result = await routineRunNowRoute.handle({ input: routine.id, deps });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.routine).toBeNull();
  });
});

describe('routineRunsListRoute.handle', () => {
  it('returns NOT_FOUND for an unknown id', async () => {
    const deps = makeDeps();
    const result = await routineRunsListRoute.handle({ input: { id: 'missing', limit: 20, cursor: null }, deps });
    expect(result).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'routine not found' } });
  });

  it('returns run history for an existing routine, respecting the limit', async () => {
    const store = createInMemoryRoutineStore({});
    const routine = await store.create(validCreateBody() as any);
    store.recordRun({ run: {
      id: 'run-1',
      routineId: routine.id,
      trigger: 'manual',
      status: 'succeeded',
      projectId: 'p',
      conversationId: 'c',
      agentRunId: 'a',
      startedAt: 1,
      completedAt: 2,
      summary: null,
      error: null,
      errorCode: null,
    } });
    const deps = makeDeps({ store });
    const result = await routineRunsListRoute.handle({ input: { id: routine.id, limit: 20, cursor: null }, deps });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.runs).toHaveLength(1);
  });
});

describe('host-bound routine factories', () => {
  it('POST ignores body ownerId and uses resolveCreator', async () => {
    const deps = makeDeps();
    const resolveCreator = vi.fn(async ({ context }: { context: { principalId: string } | undefined }) => context?.principalId ?? null);
    const spec = createRoutineCreateRoute({ path: '/admin/routines', copy: {} });
    const parsed = spec.parse({ body: validCreateBody({ ownerId: 'attacker' }), params: {}, query: {} });
    expect(parsed.ok).toBe(true); if (!parsed.ok) return;
    const result = await spec.handle({ input: parsed.value, deps: { ...deps, resolveCreator }, context: { principalId: 'owner' } });
    expect(result.ok && result.value.routine.creatorId).toBe('owner');
    expect(resolveCreator).toHaveBeenCalledWith({ context: { principalId: 'owner' } }, {});
  });
  it('missing authenticated creator refuses creation', async () => {
    const deps = makeDeps(); const create = vi.spyOn(deps.store, 'create');
    const spec = createRoutineCreateRoute({ path: '/admin/routines', copy: {} });
    const parsed = spec.parse({ body: validCreateBody(), params: {}, query: {} });
    expect(parsed.ok).toBe(true); if (!parsed.ok) return;
    expect(await spec.handle({ input: parsed.value, deps: { ...deps, resolveCreator: async () => null } })).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });
    expect(create).not.toHaveBeenCalled();
  });
  it('POST accepts optional model and agentId', async () => {
    const deps = makeDeps(); const spec = createRoutineCreateRoute({ path: '/admin/routines', copy: {} });
    const parsed = spec.parse({ body: validCreateBody({ agentId: 'claude', model: 'model-1' }), params: {}, query: {} });
    expect(parsed.ok).toBe(true); if (!parsed.ok) return;
    expect(await spec.handle({ input: parsed.value, deps: { ...deps, resolveCreator: async () => 'owner' } })).toMatchObject({ ok: true,
      value: { routine: { agentId: 'claude', model: 'model-1' } } });
  });

  it.each([['SQLITE_BUSY', 'SERVICE_UNAVAILABLE', 'ROUTINES_BUSY'], ['SQLITE_FULL', 'INSUFFICIENT_STORAGE', 'ROUTINES_DISK_FULL']])(
    'maps %s without exposing driver text', async (code, expected, reason) => {
      const deps = makeDeps(); vi.spyOn(deps.store, 'list').mockRejectedValue(Object.assign(new Error('private path'), { code }));
      const spec = createRoutineListRoute({ path: '/admin/routines', copy: { [reason]: 'Unavailable' } });
      const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
      expect(await spec.handle({ input: undefined, deps }, { reporter })).toEqual({ ok: false, error: { code: expected, message: 'Unavailable (error ERR-1111-1111-1111-0001)', details: { reason } } });
      expect(reports).toHaveLength(1);
    });
});

describe('host-bound routine route behavior', () => {
  const copy = { ROUTINE_NOT_FOUND: 'No saved routine here.', ROUTINE_RUN_ACTIVE: 'Wait for the current run.',
    ROUTINES_UNAVAILABLE: 'Wait for the scheduler.' };
  const path = '/admin/routines/:id';
  const params = { id: 'missing' };
  const missing = { ok: false, error: { code: 'NOT_FOUND', message: 'No saved routine here.', details: { reason: 'ROUTINE_NOT_FOUND' } } };

  it('relocalizes missing routine responses for detail, run history, and run now', async () => {
    const deps = makeDeps();
    expect(await createRoutineGetRoute({ path, copy }).handle({ input: 'missing', deps })).toEqual(missing);
    expect(await createRoutineRunsRoute({ path: path + '/runs', copy }).handle({ input: { id: 'missing', limit: 5, cursor: null }, deps })).toEqual(missing);
    expect(await createRoutineRunNowRoute({ path: path + '/run', copy }).handle({ input: 'missing', deps })).toEqual(missing);
    expect(deps.scheduler.runNow).not.toHaveBeenCalled();
  });

  it('translates an active run and a caller-safe lease refusal without conflating them', async () => {
    const deps = makeDeps();
    const routine = await deps.store.create({ name: 'Brief', prompt: 'Write brief', schedule: { kind: 'hourly', minute: 5 }, target: { mode: 'create_each_run' } });
    vi.mocked(deps.scheduler.runNow).mockRejectedValueOnce(new RoutineActiveError()).mockRejectedValueOnce(new ClientFacingError({ apiError: {
      code: 'SERVICE_UNAVAILABLE', message: 'Routine lease lost', details: { reason: 'ROUTINES_UNAVAILABLE' },
    } }));
    const run = createRoutineRunNowRoute({ path: path + '/run', copy });
    expect(await run.handle({ input: routine.id, deps })).toEqual({ ok: false, error: { code: 'CONFLICT', message: 'Wait for the current run.', details: { reason: 'ROUTINE_RUN_ACTIVE' } } });
    expect(await run.handle({ input: routine.id, deps })).toEqual({ ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Wait for the scheduler.', details: { reason: 'ROUTINES_UNAVAILABLE' } } });
  });

  it('answers typed refusals with their own text and no incident, and a storage fault with fixed copy and a real id', async () => {
    const deps = makeDeps();
    const record = vi.fn(() => ({ errorId: 'ERR-AAAA-AAAA-AAAA-0001' }));
    const routine = await deps.store.create({ name: 'Brief', prompt: 'Write brief', schedule: { kind: 'hourly', minute: 5 }, target: { mode: 'create_each_run' } });
    vi.mocked(deps.scheduler.runNow).mockRejectedValueOnce(new RoutineActiveError())
      .mockRejectedValueOnce(Object.assign(new Error('SQLITE: /private/path/db busy'), { code: 'SQLITE_BUSY' }));
    const run = createRoutineRunNowRoute({ path: path + '/run', copy });
    expect(await run.handle({ input: routine.id, deps }, { reporter: { record } })).toEqual({ ok: false, error: { code: 'CONFLICT', message: 'Wait for the current run.', details: { reason: 'ROUTINE_RUN_ACTIVE' } } });
    expect(record).not.toHaveBeenCalled();
    const busy = await run.handle({ input: routine.id, deps }, { reporter: { record } });
    expect(busy).toMatchObject({ ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Routine storage is unavailable (error ERR-AAAA-AAAA-AAAA-0001)' } });
    expect(JSON.stringify(busy)).not.toContain('/private/path');
    expect(record).toHaveBeenCalledOnce();
  });

  it('uses a host default target only if the request omits one, and requires a target when both are absent', async () => {
    const deps = makeDeps();
    const spec = createRoutineCreateRoute({ path: '/admin/routines', copy });
    const parsed = spec.parse({ body: validCreateBody({ target: undefined }), params: {}, query: {} });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
    const trusted = { ...deps, resolveCreator: async () => 'ana' };
    expect(await spec.handle({ input: parsed.value, deps: trusted })).toEqual({ ok: false, error: { code: 'BAD_REQUEST', message: 'target is required' } });
    expect(await deps.store.list()).toEqual([]);
    const target = { mode: 'reuse', projectId: 'project-available' } as const;
    expect(await spec.handle({ input: parsed.value, deps: { ...trusted, defaults: { target } } })).toMatchObject({ ok: true, value: { routine: { target, creatorId: 'ana' } } });
    expect(await deps.store.list()).toMatchObject([{ target, creatorId: 'ana' }]);
    const explicit = spec.parse({ body: validCreateBody({ name: 'Explicit project choice' }), params: {}, query: {} });
    if (!explicit.ok) throw new Error(JSON.stringify(explicit.error));
    expect(await spec.handle({ input: explicit.value, deps: { ...trusted, defaults: { target } } })).toMatchObject({
      ok: true, value: { routine: { name: 'Explicit project choice', target: { mode: 'create_each_run' } } },
    });
    expect((await deps.store.list()).find(routine => routine.name === 'Explicit project choice')?.target)
      .toEqual({ mode: 'create_each_run' });

  });

  it('rejects invalid update and delete revisions before handing anything to the routine store', () => {
    const patch = createRoutineUpdateRoute({ path, copy });
    const remove = createRoutineDeleteRoute({ path, copy });
    for (const expectedRevision of [null, '3', 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(patch.parse({ params, query: {}, body: { name: 'New brief', expectedRevision } }))
        .toEqual({ ok: false, error: { code: 'BAD_REQUEST', message: 'expectedRevision must be a positive safe integer' } });
    }
    expect(patch.parse({ params, query: {}, body: { schedule: { kind: 'unknown' } } }))
      .toMatchObject({ ok: false, error: { code: 'BAD_REQUEST', details: { reason: 'INVALID_SCHEDULE' } } });
    for (const revision of ['0', '1.5', ' 3', '9007199254740992', ['3', '4']]) {
      expect(remove.parse({ params, query: { revision }, body: undefined }))
        .toEqual({ ok: false, error: { code: 'BAD_REQUEST', message: 'revision must be a positive safe integer' } });
    }
    expect(remove.parse({ params: {}, query: {}, body: undefined })).toEqual({ ok: false, error: { code: 'BAD_REQUEST', message: 'id must be a non-empty path parameter' } });
  });

  it('forwards revisions to commits, reschedules only changed routines, and unschedules only a deletion', async () => {
    const fireAt = new Date(Date.UTC(2026, 10, 27, 13));
    const deps = makeDeps({ scheduler: makeScheduler({ nextRunAt: () => fireAt }) });
    const original = await deps.store.create({ name: 'Brief', prompt: 'Write brief', schedule: { kind: 'hourly', minute: 5 }, target: { mode: 'create_each_run' } });
    // Produce revision 4 through real updates before observing the HTTP commits.
    for (const name of ['Draft brief', 'Working brief', 'Brief']) {
      await deps.store.update({ id: original.id, patch: { name } });
    }
    expect((await deps.store.get({ id: original.id }))?.revision).toBe(4);
    const update = vi.spyOn(deps.store, 'update');
    const removeFromStore = vi.spyOn(deps.store, 'delete');
    const params = { id: original.id };
    const patch = createRoutineUpdateRoute({ path, copy });
    const remove = createRoutineDeleteRoute({ path, copy });
    const patchInput = patch.parse({ params, query: {}, body: { name: 'Renamed brief', expectedRevision: 4 } });
    if (!patchInput.ok) throw new Error(JSON.stringify(patchInput.error));
    expect(await patch.handle({ input: patchInput.value, deps })).toMatchObject({ ok: true, value: { routine: { id: original.id, name: 'Renamed brief', nextRunAt: fireAt.getTime() } } });
    expect(update.mock.calls).toEqual([[{ id: original.id, patch: { name: 'Renamed brief' } }, { expectedRevision: 4 }]]);
    expect((await deps.store.get({ id: original.id }))?.name).toBe('Renamed brief');
    expect(deps.scheduler.rescheduleOne).toHaveBeenCalledExactlyOnceWith({ routineId: original.id });

    const deleteInput = remove.parse({ params, query: { revision: '5' }, body: undefined });
    if (!deleteInput.ok) throw new Error(JSON.stringify(deleteInput.error));
    expect(await remove.handle({ input: deleteInput.value, deps })).toEqual({ ok: true, value: { ok: true } });
    expect(await deps.store.get({ id: original.id })).toBeNull();
    const legacyDelete = remove.parse({ params: { id: 'missing' }, query: {}, body: undefined });
    if (!legacyDelete.ok) throw new Error(JSON.stringify(legacyDelete.error));
    expect(await remove.handle({ input: legacyDelete.value, deps })).toEqual(missing);
    expect(removeFromStore.mock.calls).toEqual([[{ id: original.id }, { expectedRevision: 5 }], [{ id: 'missing' }, {}]]);
    expect(deps.scheduler.unschedule).toHaveBeenCalledExactlyOnceWith({ routineId: original.id });
    expect(await patch.handle({ input: { id: 'missing', patch: { name: 'Never saved' } }, deps })).toEqual(missing);
    expect(deps.scheduler.rescheduleOne).toHaveBeenCalledExactlyOnceWith({ routineId: original.id });
  });

  it('refuses a reuse target whose project does not exist, leaving the stored routine and scheduler untouched', async () => {
    const deps = makeDeps();
    const seeded = await deps.store.create({ name: 'Brief', prompt: 'Write brief', schedule: { kind: 'hourly', minute: 5 }, target: { mode: 'create_each_run' } });
    const projectExists = vi.fn(async () => false);
    const update = vi.spyOn(deps.store, 'update');
    const result = await routineUpdateRoute.handle({
      input: { id: seeded.id, patch: { target: { mode: 'reuse', projectId: 'ghost-project' } as const } },
      deps: { ...deps, projectExists },
    });
    expect(result).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'target project ghost-project not found' } });
    expect(projectExists).toHaveBeenCalledExactlyOnceWith({ projectId: 'ghost-project' });
    expect(update).not.toHaveBeenCalled();
    expect(deps.scheduler.rescheduleOne).not.toHaveBeenCalled();
    expect(await deps.store.get({ id: seeded.id })).toMatchObject({ target: { mode: 'create_each_run' } });
  });

  it('reports a missing routine by id after committing a name-only patch, without consulting the project or rescheduling', async () => {
    const deps = makeDeps();
    const projectExists = vi.fn(async () => true);
    const update = vi.spyOn(deps.store, 'update');
    const result = await routineUpdateRoute.handle({
      input: { id: 'missing-routine', patch: { name: 'Never saved' } },
      deps: { ...deps, projectExists },
    });
    expect(result).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'routine not found' } });
    expect(update).toHaveBeenCalledExactlyOnceWith({ id: 'missing-routine', patch: { name: 'Never saved' } });
    expect(projectExists).not.toHaveBeenCalled();
    expect(deps.scheduler.rescheduleOne).not.toHaveBeenCalled();
  });

  it('persists an existing reuse target and reschedules the patched routine exactly once', async () => {
    const fireAt = new Date(Date.UTC(2026, 11, 1, 9));
    const deps = makeDeps({ scheduler: makeScheduler({ nextRunAt: () => fireAt }) });
    const seeded = await deps.store.create({ name: 'Brief', prompt: 'Write brief', schedule: { kind: 'hourly', minute: 5 }, target: { mode: 'create_each_run' } });
    const projectExists = vi.fn(async () => true);
    const target = { mode: 'reuse', projectId: 'project-available' } as const;
    const result = await routineUpdateRoute.handle({
      input: { id: seeded.id, patch: { target } },
      deps: { ...deps, projectExists },
    });
    expect(projectExists).toHaveBeenCalledExactlyOnceWith({ projectId: 'project-available' });
    expect(result).toMatchObject({ ok: true, value: { routine: { id: seeded.id, target, nextRunAt: fireAt.getTime() } } });
    expect(await deps.store.get({ id: seeded.id })).toMatchObject({ target });
    expect(deps.scheduler.rescheduleOne).toHaveBeenCalledExactlyOnceWith({ routineId: seeded.id });
  });

  it('maps unavailable storage on each write and rethrows an unexpected storage error unchanged', async () => {
    const deps = makeDeps();
    const busy = Object.assign(new Error('private database path'), { code: 'SQLITE_BUSY' });
    vi.spyOn(deps.store, 'create').mockRejectedValueOnce(busy);
    vi.spyOn(deps.store, 'update').mockRejectedValueOnce(busy);
    const unexpected = new Error('unexpected store failure');
    vi.spyOn(deps.store, 'delete').mockRejectedValueOnce(busy).mockRejectedValueOnce(unexpected);
    const create = createRoutineCreateRoute({ path, copy });
    const patch = createRoutineUpdateRoute({ path, copy });
    const remove = createRoutineDeleteRoute({ path, copy });
    const parsed = create.parse({ params, query: {}, body: validCreateBody() });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001', 'ERR-1111-1111-1111-0002', 'ERR-1111-1111-1111-0003'], iso: '2026-01-01T00:00:00.000Z' });
    const unavailable = (id: string) => ({ ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: `Routine storage is unavailable (error ${id})`, details: { reason: 'ROUTINES_BUSY' } } });
    expect(await create.handle({ input: parsed.value, deps: { ...deps, resolveCreator: async () => 'ana' } }, { reporter })).toEqual(unavailable('ERR-1111-1111-1111-0001'));
    expect(await patch.handle({ input: { id: 'r', patch: { enabled: false } }, deps }, { reporter })).toEqual(unavailable('ERR-1111-1111-1111-0002'));
    expect(await remove.handle({ input: { id: 'r' }, deps }, { reporter })).toEqual(unavailable('ERR-1111-1111-1111-0003'));
    expect(reports).toHaveLength(3);
    await expect(remove.handle({ input: { id: 'r' }, deps }, { reporter })).rejects.toBe(unexpected);
    expect(reports).toHaveLength(3);
    expect(deps.scheduler.rescheduleOne).not.toHaveBeenCalled();
    expect(deps.scheduler.unschedule).not.toHaveBeenCalled();
  });
});

describe('createRoutineCreateRoute.parse', () => {
  const spec = createRoutineCreateRoute({ path: '/admin/routines', copy: {} });
  it('rejects a non-object body', () => {
    const result = spec.parse({ body: 'nope', query: {}, params: {} });
    expect(result).toEqual({ ok: false, error: { code: 'BAD_REQUEST', message: 'body must be a JSON object' } });
  });

  it('rejects a missing/blank name', () => {
    const result = spec.parse({ body: validCreateBody({ name: '  ' }), query: {}, params: {} });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('name is required');
  });

  it('rejects a missing/blank prompt', () => {
    const result = spec.parse({ body: validCreateBody({ prompt: '' }), query: {}, params: {} });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('prompt is required');
  });

  it('rejects an invalid schedule, surfacing validateSchedule\'s own message', () => {
    const result = spec.parse({
      body: validCreateBody({ schedule: { kind: 'hourly', minute: 99 } }),
      query: {},
      params: {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/hourly\.minute/);
  });

  it('accepts either missedRun setting and refuses any other value', () => {
    for (const missedRun of ['catch-up-one', 'skip'] as const) {
      expect(spec.parse({ body: validCreateBody({ missedRun }), query: {}, params: {} })).toMatchObject({ ok: true, value: { missedRun } });
    }
    expect(spec.parse({ body: validCreateBody({ missedRun: 'later' }), query: {}, params: {} })).toMatchObject({ ok: false,
      error: { code: 'BAD_REQUEST', message: "missedRun must be 'catch-up-one' or 'skip' when provided" } });
    const omitted = spec.parse({ body: validCreateBody(), query: {}, params: {} });
    expect(omitted.ok && 'missedRun' in omitted.value).toBe(false);
  });

  it('rejects a body with name genuinely omitted while every other valid field remains', () => {
    const body = Object.fromEntries(Object.entries(validCreateBody()).filter(([key]) => key !== 'name'));
    const result = spec.parse({ body, query: {}, params: {} });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({ code: 'BAD_REQUEST', message: 'name is required' });
      expect(result.error).not.toMatchObject({ details: { reason: 'INVALID_SCHEDULE' } });
    }
  });

  it('rejects a body with prompt genuinely omitted while every other valid field remains', () => {
    const body = Object.fromEntries(Object.entries(validCreateBody()).filter(([key]) => key !== 'prompt'));
    const result = spec.parse({ body, query: {}, params: {} });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({ code: 'BAD_REQUEST', message: 'prompt is required' });
      expect(result.error).not.toMatchObject({ details: { reason: 'INVALID_SCHEDULE' } });
    }
  });

  it('rejects a body with schedule genuinely omitted and tags the error INVALID_SCHEDULE', () => {
    const body = Object.fromEntries(Object.entries(validCreateBody()).filter(([key]) => key !== 'schedule'));
    const result = spec.parse({ body, query: {}, params: {} });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({
        code: 'BAD_REQUEST',
        message: 'schedule is required',
        details: { reason: 'INVALID_SCHEDULE' },
      });
    }
  });

  it('rejects an invalid target, surfacing validateTarget\'s own message', () => {
    const result = spec.parse({
      body: validCreateBody({ target: { mode: 'reuse', projectId: '' } }),
      query: {},
      params: {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/projectId/);
  });

  it('rejects a non-string/empty skillId', () => {
    const result = spec.parse({ body: validCreateBody({ skillId: '' }), query: {}, params: {} });
    expect(result.ok).toBe(false);
  });

  it('rejects a non-string/empty agentId', () => {
    const result = spec.parse({ body: validCreateBody({ agentId: '' }), query: {}, params: {} });
    expect(result.ok).toBe(false);
  });

  it('accepts an explicit null skillId/agentId', () => {
    const result = spec.parse({
      body: validCreateBody({ skillId: null, agentId: null }),
      query: {},
      params: {},
    });
    expect(result).toEqual({
      ok: true,
      value: expect.objectContaining({ skillId: null, agentId: null }),
    });
  });

  it('omits skillId/agentId entirely when absent, rather than as undefined', () => {
    const result = spec.parse({ body: validCreateBody(), query: {}, params: {} });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect('skillId' in result.value).toBe(false);
      expect('agentId' in result.value).toBe(false);
    }
  });

  it('accepts skillId/agentId strings without trimming (matches OD, which trims name/prompt but not these two)', () => {
    const result = spec.parse({
      body: validCreateBody({ skillId: ' skill-1 ', agentId: 'agent-1' }),
      query: {},
      params: {},
    });
    expect(result).toEqual({
      ok: true,
      value: expect.objectContaining({ skillId: ' skill-1 ', agentId: 'agent-1' }),
    });
  });

  it('rejects a non-object context', () => {
    const result = spec.parse({ body: validCreateBody({ context: 'nope' }), query: {}, params: {} });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('context must be an object');
  });

  it('rejects a context array field that is not an array', () => {
    const result = spec.parse({
      body: validCreateBody({ context: { skillIds: 'nope' } }),
      query: {},
      params: {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('context.skillIds must be an array');
  });

  it('rejects a context array field with a non-string entry', () => {
    const result = spec.parse({
      body: validCreateBody({ context: { skillIds: [42] } }),
      query: {},
      params: {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('context.skillIds must contain strings');
  });

  it('trims and de-duplicates context array entries, dropping blanks', () => {
    const result = spec.parse({
      body: validCreateBody({ context: { skillIds: [' a ', 'a', '', '  ', 'b'] } }),
      query: {},
      params: {},
    });
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ context: { skillIds: ['a', 'b'] } }) });
  });

  it('drops a context field entirely when its cleaned array is empty, rather than keeping []', () => {
    const result = spec.parse({
      body: validCreateBody({ context: { skillIds: ['', '  '] } }),
      query: {},
      params: {},
    });
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ context: {} }) });
  });

  it('omits absent context and defaults explicit null to {}', () => {
    expect(spec.parse({ body: validCreateBody(), query: {}, params: {} })).toEqual({
      ok: true,
      value: { name: 'Daily brief', prompt: 'Summarize the day', schedule: { kind: 'hourly', minute: 5 }, target: { mode: 'create_each_run' } },
    });
    expect(spec.parse({ body: validCreateBody({ context: null }), query: {}, params: {} })).toEqual({
      ok: true,
      value: expect.objectContaining({ context: {} }),
    });
  });

  it('accepts every context field (skillIds/pluginIds/mcpServerIds/connectorIds)', () => {
    const result = spec.parse({
      body: validCreateBody({
        context: { skillIds: ['s1'], pluginIds: ['p1'], mcpServerIds: ['m1'], connectorIds: ['c1'] },
      }),
      query: {},
      params: {},
    });
    expect(result).toEqual({
      ok: true,
      value: expect.objectContaining({
        context: { skillIds: ['s1'], pluginIds: ['p1'], mcpServerIds: ['m1'], connectorIds: ['c1'] },
      }),
    });
  });

  it('rejects a non-boolean enabled', () => {
    const result = spec.parse({ body: validCreateBody({ enabled: 'yes' }), query: {}, params: {} });
    expect(result.ok).toBe(false);
  });

  it('omits enabled entirely when absent, and includes it when provided', () => {
    const absent = spec.parse({ body: validCreateBody(), query: {}, params: {} });
    expect(absent.ok && 'enabled' in absent.value).toBe(false);
    const present = spec.parse({ body: validCreateBody({ enabled: false }), query: {}, params: {} });
    expect(present).toEqual({ ok: true, value: expect.objectContaining({ enabled: false }) });
  });

  it('falls back to String(error) for a non-Error throw from validateSchedule (defensive; real validateSchedule always throws genuine Errors)', () => {
    vi.mocked(validateSchedule).mockImplementationOnce(() => {
      // eslint-disable-next-line @typescript-eslint/no-throw-literal
      throw 'raw schedule failure';
    });
    const result = spec.parse({ body: validCreateBody(), query: {}, params: {} });
    expect(result).toEqual({ ok: false, error: { code: 'BAD_REQUEST', message: 'raw schedule failure', details: { reason: 'INVALID_SCHEDULE' } } });
  });

  it('accepts a fully valid minimal body', () => {
    const result = spec.parse({ body: validCreateBody(), query: {}, params: {} });
    expect(result).toEqual({
      ok: true,
      value: {
        name: 'Daily brief',
        prompt: 'Summarize the day',
        schedule: { kind: 'hourly', minute: 5 },
        target: { mode: 'create_each_run' },
      },
    });
  });
});

describe('createRoutineUpdateRoute.parse', () => {
  const spec = createRoutineUpdateRoute({ path: '/admin/routines/:id', copy: {} });
  it('rejects a missing id before validating the body', () => {
    const result = spec.parse({ body: {}, query: {}, params: {} });
    expect(result).toEqual({
      ok: false,
      error: { code: 'BAD_REQUEST', message: 'id must be a non-empty path parameter', details: { reason: 'INVALID_SCHEDULE' } },
    });
  });

  it('rejects a non-object body', () => {
    const result = spec.parse({ body: 'nope', query: {}, params: { id: 'routine-1' } });
    expect(result).toEqual({ ok: false, error: { code: 'BAD_REQUEST', message: 'body must be a JSON object', details: { reason: 'INVALID_SCHEDULE' } } });
  });

  it('accepts an empty patch object (no fields to update)', () => {
    const result = spec.parse({ body: {}, query: {}, params: { id: 'routine-1' } });
    expect(result).toEqual({ ok: true, value: { id: 'routine-1', patch: {} } });
  });

  it('validates and includes only the fields present in the body', () => {
    const result = spec.parse({
      body: { name: 'new name', enabled: false },
      query: {},
      params: { id: 'routine-1' },
    });
    expect(result).toEqual({ ok: true, value: { id: 'routine-1', patch: { name: 'new name', enabled: false } } });
  });

  it('rejects an invalid name when present', () => {
    const result = spec.parse({ body: { name: '' }, query: {}, params: { id: 'routine-1' } });
    expect(result.ok).toBe(false);
  });

  it('rejects an invalid prompt when present', () => {
    const result = spec.parse({ body: { prompt: '' }, query: {}, params: { id: 'routine-1' } });
    expect(result.ok).toBe(false);
  });

  it('includes a valid prompt patch', () => {
    const result = spec.parse({ body: { prompt: 'new prompt' }, query: {}, params: { id: 'routine-1' } });
    expect(result).toEqual({ ok: true, value: { id: 'routine-1', patch: { prompt: 'new prompt' } } });
  });

  it('rejects an invalid schedule when present', () => {
    const result = spec.parse({
      body: { schedule: { kind: 'hourly', minute: 99 } },
      query: {},
      params: { id: 'routine-1' },
    });
    expect(result.ok).toBe(false);
  });

  it('includes a valid schedule patch', () => {
    const result = spec.parse({
      body: { schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' } },
      query: {},
      params: { id: 'routine-1' },
    });
    expect(result).toEqual({
      ok: true,
      value: { id: 'routine-1', patch: { schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' } } },
    });
  });

  it('rejects an invalid target when present', () => {
    const result = spec.parse({
      body: { target: { mode: 'reuse', projectId: '' } },
      query: {},
      params: { id: 'routine-1' },
    });
    expect(result.ok).toBe(false);
  });

  it('includes a valid target patch', () => {
    const result = spec.parse({
      body: { target: { mode: 'reuse', projectId: 'proj-1' } },
      query: {},
      params: { id: 'routine-1' },
    });
    expect(result).toEqual({
      ok: true,
      value: { id: 'routine-1', patch: { target: { mode: 'reuse', projectId: 'proj-1' } } },
    });
  });

  it('accepts and clears skillId/agentId to null', () => {
    const result = spec.parse({
      body: { skillId: null, agentId: null },
      query: {},
      params: { id: 'routine-1' },
    });
    expect(result).toEqual({ ok: true, value: { id: 'routine-1', patch: { skillId: null, agentId: null } } });
  });

  it('rejects an invalid skillId/agentId when present', () => {
    expect(spec.parse({ body: { skillId: 42 }, query: {}, params: { id: 'routine-1' } }).ok).toBe(false);
    expect(spec.parse({ body: { agentId: '' }, query: {}, params: { id: 'routine-1' } }).ok).toBe(false);
  });

  it('rejects an invalid context when present', () => {
    const result = spec.parse({ body: { context: 'nope' }, query: {}, params: { id: 'routine-1' } });
    expect(result.ok).toBe(false);
  });

  it('includes a valid context patch', () => {
    const result = spec.parse({
      body: { context: { skillIds: ['a'] } },
      query: {},
      params: { id: 'routine-1' },
    });
    expect(result).toEqual({ ok: true, value: { id: 'routine-1', patch: { context: { skillIds: ['a'] } } } });
  });

  it('rejects a non-boolean enabled when present', () => {
    const result = spec.parse({ body: { enabled: 'no' }, query: {}, params: { id: 'routine-1' } });
    expect(result.ok).toBe(false);
  });
});

describe('once and cron schedules over HTTP', () => {
  const inPastMessage = 'ROUTINE_SCHEDULE_IN_PAST: once.at 2026-12-14T09:00:00.000Z is not in the future (now 2026-12-14T09:05:12.000Z); pick a later time';
  const pastOnce = { kind: 'once', at: Date.parse('2026-12-14T09:00:00.000Z'), timezone: 'Europe/London' };

  it('refuses a once time already past on create and on update, with the ROUTINE_SCHEDULE_IN_PAST text', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T09:05:12.000Z'));
    try {
      const refused = { ok: false, error: { code: 'BAD_REQUEST', message: inPastMessage, details: { reason: 'INVALID_SCHEDULE' } } };
      const create = createRoutineCreateRoute({ path: '/admin/routines', copy: {} });
      expect(create.parse({ body: validCreateBody({ schedule: pastOnce }), query: {}, params: {} })).toMatchObject(refused);
      const update = createRoutineUpdateRoute({ path: '/admin/routines/:id', copy: {} });
      expect(update.parse({ body: { schedule: pastOnce }, query: {}, params: { id: 'routine-1' } })).toMatchObject(refused);
      expect(routineUpdateRoute.parse({ body: { schedule: pastOnce }, query: {}, params: { id: 'routine-1' } }))
        .toMatchObject({ ok: false, error: { code: 'BAD_REQUEST', message: inPastMessage } });
      // One minute later than now is accepted.
      const future = { ...pastOnce, at: Date.parse('2026-12-14T09:06:12.000Z') };
      expect(create.parse({ body: validCreateBody({ schedule: future }), query: {}, params: {} })).toMatchObject({ ok: true, value: { schedule: future } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('creates a cron routine and reads it back with its schedule and next run', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Monday 14 December 2026, 07:00 in New York.
    vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
    const db = new Database(':memory:');
    const kernel = sqliteKernel<unknown>({ source: db });
    try {
      await migrateJiniRoutines({ kernel, runMigrations });
      const { store } = createSqliteRoutineStore({ db, scope: 'workspace' }, { now: Date.now });
      const deps = { store, scheduler: makeScheduler() };
      const schedule = { kind: 'cron', expression: '30 9 * * MON-FRI', timezone: 'America/New_York' };
      const create = createRoutineCreateRoute({ path: '/admin/routines', copy: {} });
      const parsed = create.parse({ body: validCreateBody({ schedule }), query: {}, params: {} });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
      const created = await create.handle({ input: parsed.value, deps: { ...deps, resolveCreator: async () => 'owner' } });
      if (!created.ok) throw new Error(JSON.stringify(created.error));
      // 09:30 EST is 14:30Z, computed by the store from the cron expression.
      const nextRunAt = Date.parse('2026-12-14T14:30:00.000Z');
      expect(created.value.routine).toMatchObject({ schedule, nextRunAt });
      expect(deps.scheduler.rescheduleOne).toHaveBeenCalledExactlyOnceWith({ routineId: created.value.routine.id });
      expect(await routineGetRoute.handle({ input: created.value.routine.id, deps }))
        .toMatchObject({ ok: true, value: { routine: { id: created.value.routine.id, schedule, nextRunAt } } });
    } finally {
      vi.useRealTimers();
      await kernel.close();
      if (db.open) db.close();
    }
  });
});

describe('routine occurrence query', () => {
  it('uses engine time-zone math and keeps results scoped to the host tenant', async () => {
    const store = createInMemoryRoutineStore({});
    const schedule = { kind: 'daily', time: '09:00', timezone: 'America/Los_Angeles' } as const;
    const routine = await store.create({ name: 'Visible', schedule, target: { mode: 'create_each_run' }, prompt: 'Test' }, { tenant: 'a' });
    await store.create({ name: 'Hidden', schedule, target: { mode: 'create_each_run' }, prompt: 'Test' }, { tenant: 'b' });
    const { routineOccurrencesRoute } = await import('../routines.js');
    const from = '2030-12-01T00:00:00Z';
    const to = '2030-12-02T00:00:00Z';
    const input = routineOccurrencesRoute.parse({ body: {}, query: { from, to }, params: {} });
    if (!input.ok) throw new Error(input.error.message);
    expect(await routineOccurrencesRoute.handle({ input: input.value, deps: { store, tenant: 'a' } })).toEqual({
      ok: true, value: { occurrences: [{
        id: routine.id, name: 'Visible', at: Date.UTC(2030, 11, 1, 17), nextAt: Date.UTC(2030, 11, 2, 17), previousAt: null,
      }] },
    });
  });

  it('rejects local timestamps with a coded range error', async () => {
    const { routineOccurrencesRoute } = await import('../routines.js');
    expect(routineOccurrencesRoute.parse({ body: {}, query: { from: '2030-12-01T00:00:00', to: '2030-12-02T00:00:00Z' }, params: {} }))
      .toMatchObject({ ok: false, error: { details: { reason: 'ROUTINE_OCCURRENCE_RANGE_INVALID' } } });
  });
});
