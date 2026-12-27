import { expect, it } from 'vitest';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

it('counts and times every query on its request span, including the ones too fast to record', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'unit', commit: 'abc' } });
  let time = 1_000;
  const port = createSqliteTraceObservabilityPort({ store }, { now: () => time, recordDbQueries: 50 });
  const query = (ms: number) => {
    const tracker = port.trackDbQuery({ system: 'sqlite' });
    time += ms;
    tracker.end({ operation: 'select' });
  };

  const request = port.trackRequest({ method: 'GET', path: '/things' });
  request.run!(() => {
    query(10);
    port.trackOperation({ name: 'things.list' }).run(() => query(80));
  });
  query(5); // Outside the request.
  request.end({ statusCode: 200, routePattern: '/things' });
  await store.flush({});

  const rows = await db.query({ sql: "SELECT kind, attributes FROM spans WHERE kind IN ('http.request', 'db.query') ORDER BY kind" });
  expect(rows.map(row => row.kind)).toEqual(['db.query', 'http.request']);
  expect(JSON.parse(String(rows[1]!.attributes))).toMatchObject({ 'db.query_count': 2, 'db.query_time_ms': 90 });
  await store.close({});
});

it('keeps quick queries with a parent and preserves standalone slow queries and failures', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'unit', commit: 'abc' } });
  let time = 1_000;
  const port = createSqliteTraceObservabilityPort({ store }, { now: () => time });
  const query = (operation: string, ms: number, error?: Error) => {
    const tracker = port.trackDbQuery({ system: 'sqlite' });
    time += ms;
    tracker.end({ operation, error });
  };

  query('poll', 50);
  query('slow', 51);
  query('failed', 0, new Error('Query failed'));
  const finished = { kind: 'db.query', name: 'db', startedAt: 1_000, durationMs: 1, failed: false };
  port.recordFinished!({ ...finished, outcome: 'finished-poll' });
  port.recordFinished!({ ...finished, outcome: 'finished-child',
    traceparent: `00-${'1'.repeat(32)}-${'2'.repeat(16)}-01` });
  const request = port.trackRequest({ method: 'GET', path: '/things' });
  request.run!(() => query('child', 0));
  request.end({ statusCode: 200, routePattern: '/things' });
  await store.flush({});

  const rows = await db.query({ sql: "SELECT outcome, parent_span_id FROM spans WHERE kind = 'db.query' ORDER BY outcome" });
  expect(rows.map(row => [row.outcome, row.parent_span_id !== null])).toEqual([
    ['child', true], ['failed', false], ['finished-child', true], ['slow', false],
  ]);
  await store.close({});
});
