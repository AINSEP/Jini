import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Result } from '@jini-ai/core/contracts/server';
import { missingRoutineHandler, RoutineHandlerRegistry, type RoutineJobHandler } from '../../routines/handlers.js';
import { createInMemoryRoutineStore } from '../../routines/routine-store.js';
import {
  createRoutineCreateRoute, routineCancelRunRoute, routineCreateRoute, routineHandlersRoute,
  routineListRoute, routinePauseRoute, routineResumeRoute, routineRunNowRoute, routineRunsListRoute, routineUpdateRoute,
} from '../routines.js';

const schedule = { kind: 'daily', time: '09:00', timezone: 'UTC' } as const;
const job = { kind: 'publish', input: { topic: 'News' } };
const target = { mode: 'create_each_run' } as const;
const handler: RoutineJobHandler = {
  kind: job.kind,
  creationApproval: 'none',
  inputSchema: z.toJSONSchema(z.object({ topic: z.string() })),
  capabilities: () => ({ tools: false, engine: 'agy' }),
  display: { label: 'Publish', summarize: () => 'Publish News' },
  start: () => ({ completion: Promise.resolve({ status: 'succeeded' }) }),
};
const description = { state: 'posted', label: 'Posted', refs: { post: '123' } };

function fixture() {
  const registry = new RoutineHandlerRegistry([handler]);
  const store = createInMemoryRoutineStore({});
  const scheduler = {
    nextRunAt: () => null, rescheduleOne: vi.fn(), unschedule: vi.fn(),
    runNow: vi.fn(), cancelRun: vi.fn(() => true),
    describeRun: vi.fn(async () => description),
    validateJob: registry.validate.bind(registry),
    jobHandler: registry.get.bind(registry), listHandlers: registry.list.bind(registry),
  };
  return { store, scheduler };
}
const body = { name: 'News', schedule, job };
const raw = (body: unknown, params = {}, query = {}) => ({ body, params, query });

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('job routes', () => {
  it('lists the host schema and reports invalid input with its reason', async () => {
    const deps = fixture();
    expect(value(await routineHandlersRoute.handle({ input: undefined, deps })).handlers)
      .toEqual([expect.objectContaining({ kind: 'publish', label: 'Publish', inputSchema: handler.inputSchema, creationApproval: 'none' })]);
    const route = createRoutineCreateRoute({ path: '/jobs', copy: {} });
    const input = value(route.parse(raw({ ...body, job: { ...job, input: { topic: 123 } } })));
    const result = await route.handle({ input, deps: { ...deps, resolveCreator: () => 'owner' } });
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED', message: expect.stringContaining('ROUTINE_JOB_INPUT_INVALID: invalid input for "publish"') } });
    expect(await deps.store.list()).toEqual([]);
  });

  it('accepts the job and persists a warning about a text-only engine', async () => {
    const deps = fixture();
    const input = value(routineCreateRoute.parse(raw({ ...body, grants: { browser: 'read' } })));
    const routine = value(await routineCreateRoute.handle({ input, deps })).routine;
    expect(routine).toMatchObject({ job, prompt: '', target, warnings: [{
      code: 'ROUTINE_ENGINE_LACKS_TOOLS',
      message: 'engine "agy" cannot call tools in scheduled runs yet; pick an engine with tools or remove browser access',
    }] });
  });

  it('rejects saving auto-pay without a cap from either create parser', () => {
    const request = raw({ ...body, spend: { autoPay: true } });
    for (const route of [routineCreateRoute, createRoutineCreateRoute({ path: '/jobs', copy: {} })]) {
      expect(route.parse(request)).toMatchObject({
        ok: false, error: { code: 'ROUTINE_SPEND_CAP_REQUIRED', message: 'ROUTINE_SPEND_CAP_REQUIRED: auto-pay is on but no spending cap is set; set a maximum amount per run, day, week or month before saving' },
      });
    }
  });

  it('combines kind, enabled, host tenant and cursor filters', async () => {
    const deps = fixture();
    const request = { ...body, target, prompt: '' };
    const a = await deps.store.create(request, { tenant: 'a' });
    const b = await deps.store.create(request, { tenant: 'a' });
    await deps.store.create(request, { tenant: 'b' });
    await deps.store.create({ ...request, enabled: false }, { tenant: 'a' });
    await deps.store.create({ ...request, job: null }, { tenant: 'a' });
    const query = { kind: 'publish', enabled: 'true', limit: '1' };
    const get = async (params: typeof query & { cursor?: string }) => value(await routineListRoute.handle({
      input: value(routineListRoute.parse(raw({}, {}, params))), deps: { ...deps, tenant: 'a' },
    }));
    const first = await get(query);
    expect(first.routines).toHaveLength(1);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await get({ ...query, cursor: first.nextCursor! });
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.routines, ...second.routines].map(row => row.id))).toEqual(new Set([a.id, b.id]));
  });

  it('uses the handler status on both routine and run history lists', async () => {
    const deps = fixture();
    const routine = await deps.store.create({ ...body, prompt: '', target });
    deps.store.recordRun({ run: {
      id: 'run', routineId: routine.id, status: 'succeeded', trigger: 'scheduled',
      startedAt: 1, completedAt: 2, summary: 'Submitted', error: null, errorCode: null,
    } });
    const list = value(await routineListRoute.handle({ input: undefined, deps }));
    expect(list.routines[0]?.lastRun).toMatchObject({ runId: 'run', description });
    const history = value(await routineRunsListRoute.handle({ input: { id: routine.id, cursor: null, limit: 10 }, deps }));
    expect(history.runs[0]).toMatchObject({ id: 'run', description });
  });

  it('pauses, resumes and refuses to resume a pending job', async () => {
    const deps = fixture();
    const { id } = await deps.store.create({ ...body, target, prompt: '' });
    expect(value(await routinePauseRoute.handle({ input: id, deps })).routine.enabled).toBe(false);
    expect(deps.scheduler.unschedule).toHaveBeenCalledWith({ routineId: id });
    expect(value(await routineResumeRoute.handle({ input: id, deps })).routine.enabled).toBe(true);
    expect(deps.scheduler.rescheduleOne).toHaveBeenCalledWith({ routineId: id });
    await deps.store.update({ id, patch: { approvalPending: true, enabled: false } });
    expect(await routineResumeRoute.handle({ input: id, deps })).toMatchObject({
      ok: false, error: { code: 'CONFLICT', details: { reason: 'ROUTINE_APPROVAL_REQUIRED' } },
    });
    expect((await deps.store.get({ id }))?.enabled).toBe(false);
  });

  it('allows management of a routine whose handler was removed without validating its old input', async () => {
    const deps = fixture();
    const { id } = await deps.store.create({ ...body, target, prompt: '', job: { kind: 'removed', input: {} } });
    expect(value(await routinePauseRoute.handle({ input: id, deps })).routine.enabled).toBe(false);
    expect(value(await routineResumeRoute.handle({ input: id, deps })).routine.enabled).toBe(true);
    const input = value(routineUpdateRoute.parse(raw({ name: 'Renamed', grants: { browser: 'read' } }, { id })));
    expect(value(await routineUpdateRoute.handle({ input, deps })).routine)
      .toMatchObject({ name: 'Renamed', job: { kind: 'removed' }, grants: { browser: 'read' } });
  });

  it('returns the generic manual run id even when the read store has no history yet', async () => {
    const deps = fixture();
    const { id } = await deps.store.create({ ...body, target, prompt: '' });
    deps.scheduler.runNow.mockResolvedValue({
      runId: 'generic-start', projectId: '', conversationId: '', agentRunId: '',
      completion: Promise.resolve({ status: 'succeeded' }),
    });
    const result = value(await routineRunNowRoute.handle({ input: id, deps }));
    expect(result).toMatchObject({ runId: 'generic-start', run: null });
    expect(result).not.toHaveProperty('agentRunId');
  });

  it('reports the exact missing-handler error from a manual attempt', async () => {
    const deps = fixture();
    const { id } = await deps.store.create({ ...body, target, prompt: '' });
    deps.scheduler.runNow.mockRejectedValue(missingRoutineHandler('publish'));
    expect(await routineRunNowRoute.handle({ input: id, deps })).toEqual({
      ok: false, error: {
        code: 'CONFLICT', details: { reason: 'ROUTINE_HANDLER_MISSING' },
        message: 'ROUTINE_HANDLER_MISSING: no handler registered for job kind "publish"',
      },
    });
  });

  it('passes both identities to cancellation and reports a run that already ended', async () => {
    const deps = fixture();
    const input = value(routineCancelRunRoute.parse(raw({}, { id: 'routine', runId: 'run' })));
    expect(value(await routineCancelRunRoute.handle({ input, deps }))).toEqual({ ok: true });
    expect(deps.scheduler.cancelRun).toHaveBeenCalledWith({ routineId: 'routine', runId: 'run' });
    deps.scheduler.cancelRun.mockReturnValue(false);
    expect(await routineCancelRunRoute.handle({ input, deps })).toMatchObject({
      ok: false, error: { code: 'NOT_FOUND', details: { reason: 'ROUTINE_RUN_NOT_ACTIVE' } },
    });
  });
});
