import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { createInMemoryEventLog } from '../../../event-log.js';
import { createRunLifecycle } from '../../../run-lifecycle.js';
import { createKernelSqliteEventLog, createSqliteEventLog, type SqliteEventLogDatabase } from '../sql/sqlite.js';

type LogInput = { db: Database.Database; clock: { nowMs(): number }; terminalEvents?: readonly string[] };

const factories = {
  sync: async ({ db, clock, terminalEvents }: LogInput) => createSqliteEventLog({ db, clock }, terminalEvents === undefined ? {} : { terminalEvents }),
  kernel: ({ db, clock, terminalEvents }: LogInput) =>
    createKernelSqliteEventLog({ kernel: sqliteKernel<SqliteEventLogDatabase>({ source: db }), clock }, terminalEvents === undefined ? {} : { terminalEvents }),
};

const HOUR = 3_600_000;
const FINISHED = { status: 'succeeded', resumable: false };

async function seededLog(open: (input: LogInput) => ReturnType<typeof factories.sync>, db: Database.Database) {
  const boot = Date.now();
  let now = boot;
  const log = await open({ db, clock: { nowMs: () => now } });
  const run = async (runId: string, hoursAgo: number, events: readonly string[]) => {
    now = boot - hoursAgo * HOUR;
    for (const event of events) await log.append({ runId, event, data: event === 'end' ? FINISHED : { contextRef: 'ctx' } });
    now = boot;
  };
  await run('ended-100h', 100, ['start', 'end']);
  await run('ended-50h', 50, ['start', 'end']);
  await run('ended-1h', 1, ['start', 'end']);
  await run('waiting-100h', 100, ['start', 'agent']);
  return { log, boot };
}

describe.each(Object.entries(factories))('%s event log — dropStoredRuns', (_name, open) => {
  it('removes only runs that ended before the limit, with all their rows', async () => {
    const db = new Database(':memory:');
    try {
      const { log, boot } = await seededLog(open, db);
      const lifecycle = createRunLifecycle({ eventLog: log }, { slowRunThresholdMs: null });
      expect(await lifecycle.dropStoredRuns!({ endedBefore: boot - 72 * HOUR })).toEqual({ dropped: 1 });
      expect(await log.listRunIds({})).toEqual(['ended-1h', 'ended-50h', 'waiting-100h']);
      expect(db.prepare("SELECT count(*) AS n FROM jini_event_log_entries WHERE run_id = 'ended-100h'").get()).toEqual({ n: 0 });
    } finally { db.close(); }
  });

  it.each(['age', 'size'] as const)('recognizes host terminal events for %s retention', async mode => {
    const db = new Database(':memory:');
    try {
      const log = await open({ db, clock: { nowMs: () => Date.now() - 100 * HOUR }, terminalEvents: ['ended', 'cancelled', 'error'] });
      for (const event of ['end', 'ended', 'cancelled', 'error', 'resumed']) {
        await log.append({ runId: event, event: event === 'resumed' ? 'error' : event, data: {} });
      }
      await log.append({ runId: 'resumed', event: 'agent', data: {} });
      const lifecycle = createRunLifecycle({ eventLog: log }, { slowRunThresholdMs: null });
      const options = mode === 'age' ? { endedBefore: Date.now() } : { maxTotalBytes: 0 };
      expect(await lifecycle.dropStoredRuns!(options)).toEqual({ dropped: 4 });
      expect(await log.listRunIds({})).toEqual(['resumed']);
    } finally { db.close(); }
  });

  it('keeps runs inside the retention window even when asked for everything', async () => {
    const db = new Database(':memory:');
    try {
      const { log, boot } = await seededLog(open, db);
      const lifecycle = createRunLifecycle({ eventLog: log }, { slowRunThresholdMs: null });
      expect(await lifecycle.dropStoredRuns!({ endedBefore: boot + HOUR })).toEqual({ dropped: 2 });
      expect(await log.listRunIds({})).toEqual(['ended-1h', 'waiting-100h']);
    } finally { db.close(); }
  });

  it('keeps a resumed run that is live again but has logged nothing since its old end', async () => {
    const db = new Database(':memory:');
    try {
      const log = await open({ db, clock: { nowMs: () => Date.now() } });
      const lifecycle = createRunLifecycle({ eventLog: log }, { slowRunThresholdMs: null });
      await lifecycle.start({ contextRef: 'ctx' }, { runId: 'resumed' });
      await lifecycle.finish({ runId: 'resumed', status: 'failed', code: 1, signal: null, resumable: true });
      db.prepare('UPDATE jini_event_log_entries SET recorded_at = ?').run(Date.now() - 100 * HOUR);
      expect(await lifecycle.resume({ runId: 'resumed' })).toMatchObject({ resumed: true });
      expect(await lifecycle.dropStoredRuns!({ endedBefore: Date.now() })).toEqual({ dropped: 0 });
      expect(await log.listRunIds({})).toEqual(['resumed']);
    } finally { db.close(); }
  });

  it.each(['maxBytesPerTable', 'maxTotalBytes'] as const)('enforces %s oldest first and counts protected runs', async limit => {
    const db = new Database(':memory:');
    try {
      const { log } = await seededLog(open, db);
      const lifecycle = createRunLifecycle({ eventLog: log }, { slowRunThresholdMs: null });
      const rows = await log.measureStoredRuns();
      const oldest = rows.find(row => row.runId === 'ended-100h')!;
      const others = rows.filter(row => row !== oldest);
      const entryBytes = others.reduce((total, row) => total + row.entryBytes, 0);
      const runBytes = others.reduce((total, row) => total + row.runBytes, 0);
      const bytes = limit === 'maxBytesPerTable' ? Math.max(runBytes, entryBytes) : runBytes + entryBytes;
      expect(await lifecycle.dropStoredRuns!({})).toEqual({ dropped: 0 });
      expect(await lifecycle.dropStoredRuns!({ [limit]: bytes })).toEqual({ dropped: 1 });
      expect(await log.listRunIds({})).toEqual(['ended-1h', 'ended-50h', 'waiting-100h']);
      expect(await lifecycle.dropStoredRuns!({ [limit]: 0 })).toEqual({ dropped: 1 });
      expect(await log.listRunIds({})).toEqual(['ended-1h', 'waiting-100h']);
    } finally { db.close(); }
  });

  it('counts multibyte text in both tables', async () => {
    const db = new Database(':memory:');
    try {
      const log = await open({ db, clock: { nowMs: () => 100 } });
      await log.append({ runId: 'é', event: 'end', data: '猫' }, { dedupeKey: 'é' });
      expect(await log.measureStoredRuns()).toEqual([{ runId: 'é', endedAt: 100, runBytes: 10, entryBytes: 28 }]);
    } finally { db.close(); }
  });

  it('rechecks the durable end marker before deleting a measured run', async () => {
    const db = new Database(':memory:');
    try {
      const { log } = await seededLog(open, db);
      const originalMeasure = log.measureStoredRuns;
      vi.spyOn(log, 'measureStoredRuns').mockImplementation(async () => {
        const sizes = await originalMeasure();
        await log.append({ runId: 'ended-100h', event: 'agent', data: {} });
        return sizes;
      });
      const lifecycle = createRunLifecycle({ eventLog: log }, { slowRunThresholdMs: null });
      expect(await lifecycle.dropStoredRuns!({ maxTotalBytes: 0 })).toEqual({ dropped: 0 });
      expect(await log.listRunIds({})).toContain('ended-100h');
    } finally { db.close(); }
  });

  it('is never run by start-up itself', async () => {
    const db = new Database(':memory:');
    try {
      const { log } = await seededLog(open, db);
      const drop = vi.spyOn(log, 'drop');
      await createRunLifecycle({ eventLog: log }, { slowRunThresholdMs: null }).rehydrate({});
      expect(drop).not.toHaveBeenCalled();
    } finally { db.close(); }
  });
});

describe('dropStoredRuns — refusals', () => {
  it('removes nothing from a log that cannot tell which runs have finished', async () => {
    const eventLog = createInMemoryEventLog({});
    await eventLog.append({ runId: 'r', event: 'end', data: FINISHED });
    await expect(createRunLifecycle({ eventLog }).dropStoredRuns!({ endedBefore: Date.now() })).rejects.toThrow('nothing was removed');
    expect(await eventLog.listRunIds({})).toEqual(['r']);
  });

  it('rejects a limit that is not a time', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    await expect(lifecycle.dropStoredRuns!({ endedBefore: Number.NaN })).rejects.toThrow(RangeError);
  });
});
