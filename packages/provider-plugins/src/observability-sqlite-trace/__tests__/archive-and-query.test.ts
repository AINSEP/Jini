import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { observeNativeSqlite, type SqliteDb } from '@jini-ai/core/contracts/storage';
import { createSqliteObservabilityProvider } from '../index.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { readTraceTimeline } from '../reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

it('looks up an archived cause through the timeline reader on a read-only connection', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trace-archive-'));
  const path = join(directory, 'traces.db');
  try {
    {
      using archive = new DatabaseSync(path);
      archive.exec(`CREATE TABLE trace_errors (error_id TEXT PRIMARY KEY, at INTEGER NOT NULL, operation TEXT NOT NULL,
        trace_id TEXT, span_id TEXT, level TEXT, label TEXT, message TEXT NOT NULL, stack TEXT, synthetic INTEGER NOT NULL);
        INSERT INTO trace_errors VALUES ('ERR-ABCD-1234-ABCD-1234', 100, 'dispatch', 'trace', NULL, 'error', NULL, 'redacted', NULL, 1)`);
    }
    const before = readFileSync(path);
    using archive = new DatabaseSync(path, { readOnly: true });
    const db = { query: ({ sql, params = [] }: Parameters<import('../contract.js').SqliteTraceDatabase['query']>[0]) =>
      archive.prepare(sql).all(...params) };
    expect(await readTraceTimeline({ db, by: { incidentId: 'ERR-ABCD-1234-ABCD-1234' } })).toEqual({
      traces: [], run: [], events: [{ kind: 'error', error_id: 'ERR-ABCD-1234-ABCD-1234', occurred_at: 100,
        result: 'failed', reasonCode: 'FAILED',
        operation: 'dispatch', trace_id: 'trace', span_id: null, level: 'error', label: null, message: 'redacted', stack: null, synthetic: 1 }],
      notice: 'Archived incident cause. Conversation events are unavailable.',
    });
    expect(await readTraceTimeline({ db, by: { incidentId: "' OR 1=1 --" } })).toEqual({
      traces: [], run: [], events: [], notice: 'No matching archived incident was found.',
    });
    expect(await readTraceTimeline({ db, by: { incidentId: 'ERR-ABCD-1234-ABCD-1234' } }, { app: 'unrelated' })).toEqual({
      traces: [], run: [], events: [], notice: 'Archived trace files only support unscoped incident lookups.',
    });
    expect(readFileSync(path)).toEqual(before);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('keeps structured SQLite result codes on the span without storing the query or its error message', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'query', commit: 'one' } });
  const port = createSqliteTraceObservabilityPort({ store });
  using native = new DatabaseSync(':memory:');
  native.exec('CREATE TABLE private_data (id INTEGER PRIMARY KEY); INSERT INTO private_data VALUES (1)');
  // This fixture uses the native statement interface, the portion shared by both SQLite drivers.
  const observed = observeNativeSqlite({ db: native as unknown as SqliteDb, tables: ['private_data'] }, { observability: port });
  const query = 'INSERT INTO private_data VALUES (1)';
  expect(() => observed.prepare(query).run()).toThrow(expect.objectContaining({ code: 'ERR_SQLITE_ERROR', errcode: 1555 }));
  await store.flush({});
  const [row] = await db.query({ sql: 'SELECT * FROM spans' });
  expect(row?.failed).toBe(1);
  expect(row?.error_message).toBeNull();
  expect(JSON.parse(String(row?.attributes))).toEqual({
    'db.system': 'sqlite', 'db.operation': 'insert', 'db.table': 'private_data',
    'db.sqlite.error_code': 'ERR_SQLITE_ERROR', 'db.sqlite.extended_error_code': 1555,
  });
  expect(JSON.stringify(row)).not.toContain(query);
  await store.close({});
});

it('does not persist query text supplied where a label belongs', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'query', commit: 'one' } });
  const port = createSqliteTraceObservabilityPort({ store });
  const sql = 'SELECT raw_secret FROM table_name';
  port.trackDbQuery({ system: sql }).end({ operation: sql, table: sql, error: Object.assign(new Error(sql), { name: sql }) });
  await store.flush({});
  expect(await db.query({ sql: 'SELECT outcome, attributes, error_type, error_message FROM spans' })).toEqual([
    { outcome: 'statement', attributes: '{}', error_type: null, error_message: null },
  ]);
  await store.close({});
});

it('stores an error name only when it reads as a fixed label', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'names', commit: 'one' } });
  const port = createSqliteTraceObservabilityPort({ store });
  const call = { method: 'GET', url: 'https://example.invalid/' };
  port.trackOutboundCall(call).end({ error: Object.assign(new Error('failed'), { name: 'a sentence written by a user' }) });
  port.trackOutboundCall(call).end({ error: new TypeError('failed') });
  await store.flush({});
  const rows = await db.query({ sql: 'SELECT error_type FROM spans' });
  expect(rows.map(row => row.error_type).sort()).toEqual(['TypeError', null]);
  await store.close({});
});

it('writes only failed or slow database queries when asked to', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'query', commit: 'one' } });
  let clock = 0;
  const port = createSqliteTraceObservabilityPort({ store }, { now: () => clock, recordDbQueries: 100 });
  for (const [table, elapsed, error] of [['fast', 100, undefined], ['slow', 101, undefined], ['broken', 1, new Error('no')]] as const) {
    const tracker = port.trackDbQuery({ system: 'sqlite' });
    clock += elapsed;
    tracker.end({ operation: 'select', table, ...(error === undefined ? {} : { error }) });
  }
  await store.flush({});
  const rows = await db.query({ sql: 'SELECT attributes, failed, ended_at - started_at AS ms FROM spans ORDER BY started_at' });
  expect(rows.map(row => [JSON.parse(String(row.attributes))['db.table'], row.failed, row.ms])).toEqual([['slow', 0, 101], ['broken', 1, 1]]);
  await store.close({});
});

it.each([
  { errorText: 'redacted' as const, recordOutboundFailureText: true, keepsText: true },
  { errorText: 'type' as const, recordOutboundFailureText: true, keepsText: false },
  { errorText: 'redacted' as const, recordOutboundFailureText: false, keepsText: false },
])('applies the store text policy to outbound exception messages ($errorText, $recordOutboundFailureText)', async ({
  errorText, recordOutboundFailureText, keepsText,
}) => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const { port, dispose } = createSqliteObservabilityProvider({
    path: ':memory:', app: 'test', scenario: 'outbound', commit: 'one', errorText, recordOutboundFailureText,
  }, { open: () => ({ ...db, close: () => {} }) });
  port.trackOutboundCall({ method: 'GET', url: 'https://example.invalid/' }).end({
    error: new TypeError('connection reset'),
  });

  await dispose({});
  expect(await db.query({ sql: 'SELECT error_type, error_message FROM spans' })).toEqual([
    { error_type: 'TypeError', error_message: keepsText ? 'connection reset' : null },
  ]);
});
