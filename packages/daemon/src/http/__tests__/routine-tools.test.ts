import Database from 'better-sqlite3';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import { RoutineService } from '../../routines/scheduler.js';
import { createSqliteRoutineStore, migrateJiniRoutines } from '../../routines/sql/routine-store.sqlite.js';
import { createToolExecutor } from '../../tool-executor.js';
import { createRoutineToolRegistrations } from '../routine-tools.js';

it('requires approval, persists host-selected routine settings, and wakes via the durable scheduler', async () => {
  const db = new Database(':memory:');
  const kernel = sqliteKernel<unknown>({ source: db });
  await migrateJiniRoutines({ kernel, runMigrations });
  const { store, persistence } = createSqliteRoutineStore({ db, scope: 'workspace' });
  const scheduler = new RoutineService({ store, persistence, agentPauseGate: { agentWorkAllowed: async () => true } }, { holderId: 'test-host' });
  onTestFinished(async () => { scheduler.stop({}); await kernel.close(); if (db.open) db.close(); });
  const wake = vi.fn(async () => ({ projectId: 'p', conversationId: 'c', agentRunId: 'wake-run',
    completion: Promise.resolve({ status: 'succeeded' as const }) }));
  scheduler.setRunHandler({ handler: wake });
  scheduler.start({});
  await scheduler.whenReady({});

  const registry = createToolRegistry({});
  const scope = vi.fn(() => ({ store, scheduler, target: { mode: 'create_each_run' as const }, agentId: 'host-agent', model: 'host-model' }));
  for (const registration of createRoutineToolRegistrations({
    policy: { authorize: ({ principal }) => principal.id === 'owner' ? 'allow' : 'deny' }, scope,
  })) registry.register(registration);
  const onConfirm = vi.fn(() => 'confirm' as 'confirm' | 'deny').mockReturnValueOnce('deny');
  const executor = createToolExecutor({ registry }, { delegate: { onConfirm } });
  const execute = (toolId: string, input: unknown, principalId = 'owner') =>
    executor.execute({ principal: { id: principalId }, run: { id: 'tool-run' }, toolId, input }, { validateCommandInput: true });
  const draft = { name: 'Brief', prompt: 'Summarize the queue', schedule: { kind: 'hourly', minute: 0 } };
  expect(await execute('routines.create', draft, 'other')).toMatchObject({ status: 'denied' });
  expect(await execute('routines.create', draft)).toMatchObject({ status: 'confirmation-denied' });
  expect(scope).not.toHaveBeenCalled();
  expect(await store.list()).toEqual([]);

  expect(await execute('routines.create', draft)).toMatchObject({ status: 'completed', output: { routine: {
    name: 'Brief', agentId: 'host-agent', model: 'host-model', createdByKind: 'agent', creatorId: 'owner',
  } } });
  const [routine] = await store.list();
  expect(routine?.nextRunAt).toEqual(expect.any(Number));
  expect(await execute('routines.list', {})).toMatchObject({ status: 'completed', output: { routines: [routine] } });
  const started = await execute('routines.run_now', { id: routine!.id });
  expect(started, JSON.stringify(started)).toMatchObject({ status: 'completed', output: { agentRunId: 'wake-run' } });
  expect(wake).toHaveBeenCalledTimes(1);
  expect((await store.listRuns({ routineId: routine!.id })).items).toMatchObject([{ agentRunId: 'wake-run', trigger: 'manual' }]);
  expect(await execute('routines.update', { id: routine!.id, expectedRevision: routine!.revision, enabled: false }))
    .toMatchObject({ status: 'completed', output: { routine: { enabled: false, nextRunAt: null } } });
  const paused = await store.get({ id: routine!.id });
  expect(await execute('routines.delete', { id: routine!.id, expectedRevision: paused!.revision }))
    .toMatchObject({ status: 'completed', output: { ok: true } });
  expect(await store.list()).toEqual([]);
  expect(onConfirm).toHaveBeenCalledTimes(5);
});
