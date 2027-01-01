import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import { RoutineService } from '../scheduler.js';
import { createSqliteRoutineStore, migrateJiniRoutines } from '../sql/routine-store.sqlite.js';

it('keeps a scheduled failure and its reason in the list, latest run and routine after reopening', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'job-history-'));
  const path = join(dir, 'jobs.sqlite');
  const db = new Database(path);
  const kernel = sqliteKernel<unknown>({ source: db });
  const outcome = { status: 'failed', errorCode: 'INDEX_BUSY', error: 'Index is busy' } as const;
  let service: RoutineService | undefined;
  try {
    await migrateJiniRoutines({ kernel, runMigrations });
    const ports = createSqliteRoutineStore({ db, scope: 'workspace' });
    const job = await ports.store.create({ name: 'Refresh', prompt: '', target: { mode: 'create_each_run' },
      schedule: { kind: 'once', timezone: 'UTC', at: Date.now() + 600 }, job: { kind: 'index', input: {} } },
    { creatorId: 'owner', createdByKind: 'agent' });
    service = new RoutineService({ ...ports, handlers: [{ kind: 'index', creationApproval: 'none',
      inputSchema: { type: 'object' }, start: () => ({ completion: Promise.resolve(outcome) }) }] }, { holderId: 'schedule-host' });
    service.start();
    await service.whenReady();
    const query = { routineId: job.id };
    await expect.poll(() => ports.store.getLatestRun(query), { timeout: 4000 }).toMatchObject({ ...outcome, trigger: 'scheduled' });
    service.stop({});
    await kernel.close();
    if (db.open) db.close();
    const reopened = new Database(path);
    try {
      const { store } = createSqliteRoutineStore({ db: reopened, scope: 'workspace' });
      expect((await store.listRuns(query)).items).toMatchObject([outcome]);
      expect(await store.getLatestRun(query)).toMatchObject(outcome);
      expect((await store.get({ id: job.id }))?.lastRun).toMatchObject(outcome);
    } finally { reopened.close(); }
  } finally {
    service?.stop({});
    if (db.open) await kernel.close();
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
