import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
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
  const query = 'SELECT private_value FROM missing_table';
  const tracker = port.trackDbQuery({ system: 'sqlite' });
  try {
    await db.query({ sql: query });
    expect.unreachable('Expected SQLite to reject the missing table');
  } catch (error) {
    expect(error).toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 1 });
    tracker.end({ operation: 'select', table: 'missing_table', error });
  }
  await store.flush({});
  const [row] = await db.query({ sql: 'SELECT * FROM spans' });
  expect(row?.failed).toBe(1);
  expect(row?.error_message).toBeNull();
  expect(JSON.parse(String(row?.attributes))).toEqual({
    'db.system': 'sqlite', 'db.operation': 'select', 'db.table': 'missing_table',
    'db.sqlite.error_code': 'ERR_SQLITE_ERROR', 'db.sqlite.extended_error_code': 1,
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
