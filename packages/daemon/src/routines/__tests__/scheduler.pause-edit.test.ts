import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import { RoutineService } from '../scheduler.js';
import { createSqliteRoutineStore, migrateJiniRoutines } from '../sql/routine-store.sqlite.js';

afterEach(() => { vi.useRealTimers(); });

it.each(['disable', 'delete'] as const)('rechecks durable state after %s during an assistant hold', async action => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 10, 24, 12));
  const db = new Database(':memory:');
  const kernel = sqliteKernel<unknown>({ source: db });
  let service: RoutineService | undefined;
  try {
    await migrateJiniRoutines({ kernel, runMigrations });
    const { store, persistence } = createSqliteRoutineStore({ db, scope: 'workspace' }, { now: Date.now });
    const routine = await store.create({ name: 'Brief', prompt: 'Brief',
      schedule: { kind: 'hourly', minute: 0 }, target: { mode: 'create_each_run' } },
    { creatorId: 'agent', createdByKind: 'agent' });
    let allowed = false;
    const effects: string[] = [];
    service = new RoutineService({ persistence, agentPauseGate: { agentWorkAllowed: async () => allowed } },
      { holderId: 'host', now: Date.now, maxArmMs: 1000 });
    service.setRunHandler({ handler: async ({ routine: row }) => {
      effects.push(row.id);
      return { projectId: 'p', conversationId: 'c', agentRunId: 'a', completion: Promise.resolve({ status: 'succeeded' }) };
    } });
    vi.setSystemTime(routine.nextRunAt!);
    service.start({});
    await service.whenReady({});
    await vi.advanceTimersByTimeAsync(0);
    expect(effects).toEqual([]);
    expect(persistence.list()[0]?.nextRunAt).toBe(routine.nextRunAt);
    if (action === 'disable') await store.setEnabled({ id: routine.id, enabled: false });
    else await store.delete({ id: routine.id });
    allowed = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(effects).toEqual([]);
    expect((await store.listRuns({ routineId: routine.id })).items).toEqual([]);
  } finally {
    service?.stop({});
    await kernel.close();
    if (db.open) db.close();
  }
});
