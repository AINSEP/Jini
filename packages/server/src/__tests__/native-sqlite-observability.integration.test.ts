import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createSqliteRoutineStore, migrateJiniRoutines } from '@jini-ai/daemon/routines/sqlite';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import { createJiniKernelBase } from '../kernel-base.js';
import { createLegacySqliteStorage } from '../storage/legacy/sqlite.js';
import { listProjects } from '../store/projects/sqlite.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(`${tmpdir()}/jini-native-telemetry-`);
  dirs.push(dir);
  return dir;
}

afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function tracking() {
  const end = vi.fn(() => { throw new Error('telemetry unavailable'); });
  const trackDbQuery = vi.fn(() => ({ run: <T>(fn: () => T) => fn(), end }));
  return { ...createNoopObservabilityPort({}), trackDbQuery, end };
}

it('observes a durable event append once, even when the telemetry sink throws', async () => {
  const { reporter } = createRecordingReporter({ ids: [], iso: '2026-01-01T00:00:00Z' });
  const observability = tracking();
  const base = await createJiniKernelBase({
    osPorts: nodeOsPorts, errors: { reporter, observability },
    storage: { kind: 'sqlite', dataDir: scratch(), open: (file, options) => new Database(file, options) },
  });
  try {
    observability.end.mockClear();
    const { run } = await base.lifecycle.start({ contextRef: 'private-context-canary' });
    expect(observability.end.mock.calls).toEqual([[{ operation: 'transaction' }]]);
    expect(await base.lifecycle.get({ runId: run.id })).toMatchObject({ id: run.id, state: 'running' });
  } finally { await base.close(); }
});

it('observes one project read and one routine transaction without passing SQL or binds', async () => {
  const observability = tracking();
  const storage = createLegacySqliteStorage({}, { observability });
  const db = new Database(':memory:');
  try {
    const projects = storage.openDatabase({ projectRoot: scratch(), open: (file, options) => new Database(file, options) });
    expect(listProjects({ db: projects })).toEqual([]);
    expect(observability.end.mock.calls).toEqual([[{ operation: 'select', table: 'projects', shape: expect.stringMatching(/^[0-9a-f]{16}$/) }]]);
    await migrateJiniRoutines({ kernel: sqliteKernel<unknown>({ source: db }), runMigrations });
    const { store } = createSqliteRoutineStore({ db, scope: 'private-scope-canary' }, { observability });
    observability.end.mockClear();
    const draft = { name: 'private-routine-canary', prompt: 'Summarize', schedule: { kind: 'hourly', minute: 0 } as const,
      target: { mode: 'create_each_run' } as const };
    const routine = await store.create(draft, { creatorId: 'private-owner-canary' });
    expect(observability.end.mock.calls).toEqual([[{ operation: 'transaction' }]]);
    expect(db.prepare('SELECT id, name FROM jini_routines').all()).toEqual([{ id: routine.id, name: draft.name }]);
  } finally { storage.closeDatabase(); db.close(); }
});
