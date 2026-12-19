import { expect, it } from 'vitest';
import { createSqliteObservabilityProvider } from '../index.js';
import { migrate } from '../schema.js';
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
