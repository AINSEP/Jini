import { readTraceTimeline } from '../reader.js';
import { sqliteObservedQueryLabel } from '@jini-ai/core/contracts/storage';
import { expect, it } from 'vitest';
import { readSqliteTraceConfiguration } from '../configuration.js';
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

it('keeps a quiet request with repeated fast queries and saves only aggregate counts', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'unit', commit: 'abc' } });
  const port = createSqliteTraceObservabilityPort({ store }, { now: () => 1_000, recordDbQueries: 50 });
  const track = (source: string) => port.trackDbQuery({ system: 'sqlite' })
    .end(sqliteObservedQueryLabel({ source, tables: ['notes'] }));
  const request = port.trackRequest({ method: 'GET', path: '/notes' });
  request.run!(() => {
    for (let index = 0; index < 10; index++) {
      track(`SELECT id FROM notes WHERE id = ${index} AND body = 'private-${index}'`);
    }
    track('SELECT id FROM notes WHERE other_id = ?');
  });
  request.end({ statusCode: 200, routePattern: '/notes', quietWhenFast: true });
  const other = port.trackRequest({ method: 'GET', path: '/other' });
  other.run!(() => track('SELECT id FROM notes WHERE id = ? AND body = ?'));
  other.end({ statusCode: 200, routePattern: '/other', quietWhenFast: true });
  await store.flush({});

  const rows = await db.query({ sql: 'SELECT kind, attributes FROM spans' });
  expect(rows.map(row => row.kind)).toEqual(['http.request']);
  expect(JSON.parse(String(rows[0]!.attributes))).toEqual(expect.objectContaining({
    'db.query_count': 11, 'db.repeated_query_shape_count': 1, 'db.max_query_shape_count': 10,
  }));
  expect(String(rows[0]!.attributes)).not.toMatch(/private-|WHERE|[0-9a-f]{16}/);
  await store.close({});
});

it('keeps even zero-duration standalone queries and repeats when explicitly requested', async () => {
  using memory = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => memory.db, path: ':memory:', tags: { app: 'test', scenario: 'unit', commit: 'abc' } });
  const { recordDbQueries } = readSqliteTraceConfiguration({ settings: { path: ':memory:', recordDbQueries: 'every' } });
  const port = createSqliteTraceObservabilityPort({ store }, { now: () => 1000, recordDbQueries });
  for (let i = 0; i < 15; i++) port.trackDbQuery({ system: 'sqlite' }).end({ operation: 'select' });
  port.recordFinished!({ kind: 'db.query', name: 'db', startedAt: 1000, durationMs: 0, failed: false, outcome: 'select' });
  await store.flush({});
  expect(await memory.db.query({ sql: "SELECT span_id FROM spans WHERE kind = 'db.query' AND parent_span_id IS NULL" })).toHaveLength(16);
  await store.close({});
});

it('reads legacy refused requests without updating the saved failed flag', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'unit', commit: 'abc' } });
  const port = createSqliteTraceObservabilityPort({ store });
  port.trackRequest({ method: 'GET', path: '/test' }).end({ statusCode: 403, routePattern: '/test' });
  await store.flush({});
  const [row] = await db.query({ sql: 'SELECT trace_id, failed FROM spans' });
  expect.soft(row?.failed).toBe(1);
  await db.exec({ sql: 'UPDATE spans SET failed = 0' });
  const trace = await readTraceTimeline({ db, by: { traceId: String(row?.trace_id) } });
  expect(trace.events[0]).toMatchObject({ outcome: '403', result: 'refused', reasonCode: 'HTTP_403' });
  expect(await db.query({ sql: 'SELECT failed FROM spans' })).toEqual([{ failed: 0 }]);
  await store.close({});
});
