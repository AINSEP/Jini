import { expect, it } from 'vitest';
import { inspect } from 'node:util';
import { migrate } from '../schema.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import type { SqliteTraceDiagnostic } from '../index.js';
import { createFlushWaiter } from '../write-queue.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'queue', commit: 'one' };
const sample = (ts: number) => ({ ts, role: 'daemon' as const, pid: 1, rss: 1 });

it('bounds ordinary writes and reserves capacity for incident causes', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags });
  for (let i = 0; i < 2_050; i++) store.recordResourceSample(sample(i));
  for (let i = 0; i < 130; i++) {
    store.recordError({ errorId: String(i), operation: 'dispatch', message: 'cause', occurredAt: i });
  }
  expect(store.droppedWrites({})).toBe(132);
  await store.flush({});
  expect(await db.query({ sql: 'SELECT count(*) AS count FROM resource_samples' })).toEqual([{ count: 1_920 }]);
  expect(await db.query({ sql: 'SELECT count(*) AS count FROM errors' })).toEqual([{ count: 128 }]);
  expect(await db.query({ sql: 'SELECT value FROM trace_counters WHERE name = ?', params: ['dropped'] })).toEqual([{ value: 132 }]);
  await store.close({});
});

it('rolls back the whole failed batch and commits a later batch', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  await db.exec({ sql: `CREATE TRIGGER reject_sample BEFORE INSERT ON resource_samples
    WHEN NEW.ts = 2 BEGIN SELECT RAISE(ABORT, 'rejected for rollback test'); END` });
  const failures: SqliteTraceDiagnostic[] = [];
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags }, {
    onFailure: event => failures.push(event),
  });
  store.recordResourceSample(sample(1));
  store.recordResourceSample(sample(2));
  await store.flush({});
  expect(await db.query({ sql: 'SELECT ts FROM resource_samples' })).toEqual([]);
  expect(failures).toHaveLength(1);
  expect(failures[0]).toMatchObject({
    kind: 'constraint', 'db.sqlite.error_code': 1811,
    error: { code: 'sqlite_trace_batch_failed', message: 'SQLite trace could not commit a batch: a trace database constraint was violated (code 1811). The batch was dropped.' },
  });
  expect(failures[0]?.error).not.toHaveProperty('cause');
  expect(inspect(failures, { depth: null, showHidden: true })).not.toMatch(/rejected for rollback test|INSERT INTO|CREATE TRIGGER/);
  expect(store.droppedWrites({})).toBe(2);
  store.recordResourceSample(sample(3));
  await store.flush({});
  expect(await db.query({ sql: 'SELECT ts FROM resource_samples' })).toEqual([{ ts: 3 }]);
  expect(await db.query({ sql: 'SELECT value FROM trace_counters' })).toEqual([{ value: 2 }]);
  await store.close({});
});

it('flush waits for the writes already admitted without waiting for all later batches', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  const enteredLaterBatch = createFlushWaiter();
  const releaseLaterBatch = createFlushWaiter();
  const store = createSqliteTraceStore({
    tags, path: ':memory:', open: () => ({
      ...db,
      async run(statement) {
        if (statement.params?.includes(200)) {
          enteredLaterBatch.resolve();
          await releaseLaterBatch.promise;
        }
        return db.run(statement);
      },
    }),
  });
  try {
    store.recordResourceSample(sample(1));
    const firstFlush = store.flush({});
    for (let i = 200; i < 203; i++) store.recordResourceSample(sample(i));
    await enteredLaterBatch.promise;
    await firstFlush;
    expect(await db.query({ sql: 'SELECT ts FROM resource_samples' })).toEqual([{ ts: 1 }]);
  } finally {
    releaseLaterBatch.resolve();
    await store.close({});
  }
});

it('reports local error admission with the incident reserve and while closing', async () => {
  using database = openTestTraceDatabase();
  // Stays open after the store lets go of it, so the saved count can be read.
  const store = createSqliteTraceStore({ open: () => ({ ...database.db, close: async () => {} }), path: ':memory:', tags });
  const port = createSqliteTraceObservabilityPort({ store });
  const report = () => port.reportError({ error: new Error('cause'), context: { operation: 'dispatch' } });
  try {
    for (let i = 0; i < 1_920; i++) store.recordResourceSample(sample(i));
    const admitted = Array.from({ length: 128 }, report);
    expect(admitted).toEqual(Array(128).fill(true));
    expect(report()).toBe(false);
    expect(store.droppedWrites({})).toBe(1);
    const closing = store.close({});
    expect(report()).toBe(false);
    await closing;
    expect(report()).toBe(false);
    expect(store.droppedWrites({})).toBe(3);
    // The third refusal came after the database was let go, so only this process knows of it.
    expect(await database.db.query({ sql: "SELECT value FROM trace_counters WHERE name = 'dropped'" })).toEqual([{ value: 2 }]);
  } finally {
    await store.close({});
  }
});
