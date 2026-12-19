import { expect, it, vi } from 'vitest';
import { createSqliteObservabilityProvider } from '../index.js';
import { serializeTraceAccess } from '../contract.js';
import { migrate } from '../schema.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'retention', commit: 'one' };

it('applies configured age retention to detached and completed trace data', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, ended_at)
    VALUES ('test', 'retention', 'one', 'finished', 1), ('test', 'retention', 'one', 'active', NULL);
    INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    VALUES ('test', 'retention', 'one', 'old', 'dispatch', 'cause', 1),
           ('other', 'retention', 'one', 'other', 'dispatch', 'cause', 1)` });
  const lease = createSqliteObservabilityProvider({ ...tags, path: ':memory:', maxAgeMs: '60000' }, { open: () => ({
    ...db, close: () => { /* The fixture owns the connection. */ },
  }) });
  lease.port.reportError({ error: new Error('recent'), context: { operation: 'dispatch', incidentId: 'recent' } });
  await lease.dispose({});
  expect(await db.query({ sql: 'SELECT error_id FROM errors ORDER BY error_id' })).toEqual([{ error_id: 'other' }, { error_id: 'recent' }]);
  expect(await db.query({ sql: 'SELECT trace_id FROM runs' })).toEqual([{ trace_id: 'active' }]);
});

it('measures the actual SQLite page budget, deleting the oldest cause before a newer one', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  const now = Date.now();
  await db.run({ sql: `INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    VALUES ('test', 'retention', 'one', 'large', 'dispatch', hex(zeroblob(1048576)), ?),
           ('test', 'retention', 'one', 'newer', 'dispatch', 'cause', ?)`, params: [now - 100, now] });
  const lease = createSqliteObservabilityProvider({ ...tags, path: ':memory:', maxBytes: 512 * 1024 }, { open: () => ({
    ...db, close: () => { /* The fixture owns the connection. */ },
  }) });
  lease.port.reportError({ error: new Error('recent'), context: { operation: 'dispatch', incidentId: 'recent' } });
  await lease.dispose({});
  expect(await db.query({ sql: 'SELECT error_id FROM errors ORDER BY error_id' })).toEqual([{ error_id: 'newer' }, { error_id: 'recent' }]);
});

it('rejects invalid retention budgets with a typed error', () => {
  expect(() => createSqliteObservabilityProvider({ ...tags, path: ':memory:', maxBytes: -1 })).toThrow(
    expect.objectContaining({ code: 'sqlite_trace_invalid_retention', message: 'maxBytes must be a positive integer.' }),
  );
});

it('continues after a bounded maintenance pass when the file still exceeds its byte budget', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  await db.run({ sql: `WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM rows WHERE n < 250)
    INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    SELECT 'test', 'retention', 'one', CAST(n AS TEXT), 'dispatch', hex(zeroblob(8192)), ? + n FROM rows`,
    params: [Date.now() - 1_000] });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags,
    retention: { maxAgeMs: 60_000, maxBytes: 192 * 1024 } });
  try {
    store.recordError({ errorId: 'recent', operation: 'dispatch', message: 'recent', occurredAt: Date.now() });
    await store.flush({});
    expect(await db.query({ sql: 'SELECT count(*) AS count FROM errors' })).toEqual([{ count: 24 }]);
    await vi.advanceTimersByTimeAsync(1_000);
    // The timer starts the asynchronous pass; this read waits for its connection transaction.
    const [result] = await serializeTraceAccess(db, () => db.query({
      sql: `SELECT (page_count - freelist_count) * page_size AS bytes
        FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()`,
    }));
    expect(result?.bytes).toBeLessThanOrEqual(192 * 1024);
    expect(await db.query({ sql: "SELECT message FROM errors WHERE error_id = 'recent'" })).toEqual([{ message: 'recent' }]);
  } finally {
    await store.close({});
    vi.useRealTimers();
  }
});
