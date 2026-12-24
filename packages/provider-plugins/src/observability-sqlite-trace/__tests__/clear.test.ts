import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { clearTrace } from '../clear.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };

it('removes what is older than the bound, then everything, and keeps the current launch', async () => {
  using memory = openTestTraceDatabase();
  const db = { ...memory.db, close: () => {} };
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags },
    { launch: { readComputerModel: async () => undefined } });
  const span = (spanId: string, startedAt: number) =>
    store.recordSpan({ spanId, traceId: 't1', parentSpanId: null, kind: 'custom', name: 'work', startedAt });
  const spans = async () => (await db.query({ sql: 'SELECT span_id FROM spans ORDER BY span_id' })).map(row => row.span_id);

  span('old', 1_000);
  span('new', 9_000);
  // Still queued, so clear has to write them first.
  await expect(store.clear({ before: 5_000 })).resolves.toEqual({ removed: 1 });
  expect(await spans()).toEqual(['new']);

  await expect(store.clear({})).resolves.toEqual({ removed: 1 });
  expect(await spans()).toEqual([]);
  expect(await db.query({ sql: 'SELECT count(*) AS launches FROM launches' })).toEqual([{ launches: 1 }]);
  await store.close({});
  await expect(store.clear({})).rejects.toThrow('The trace is closed.');
});

it('does not restore earlier losses on the first write after a full clear', async () => {
  using database = openTestTraceDatabase();
  const store = createSqliteTraceStore({ tags, path: ':memory:', open: () => database.db });
  await store.open();
  store.countLost({});
  await store.clear({});
  store.countLost({});
  store.recordError({ errorId: 'current', operation: 'dispatch', message: 'new record', occurredAt: 100 });
  await store.flush({});
  expect(await store.storedLosses({})).toBe(1);
  await store.close({});
});


it('clears a large table in separate transactions without rewriting the database', async () => {
  using database = openTestTraceDatabase();
  const exec = vi.spyOn(database.db, 'exec');
  const inTransaction = database.db.transaction;
  const transaction = vi.spyOn(database.db, 'transaction');
  const store = createSqliteTraceStore({ tags, path: ':memory:', open: () => database.db });
  await store.open();
  await database.db.exec({ sql: `WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 130)
    INSERT INTO spans(app,scenario,"commit",span_id, kind, name, started_at)
    SELECT 'test','unit','abc',printf('%04d',i),'operation','work',1 FROM ids` });
  let append = true;
  const run = database.db.run;
  let deletedSpans = false;
  vi.spyOn(database.db, 'run').mockImplementation(statement => {
    if (statement.sql.startsWith('DELETE FROM spans')) deletedSpans = true;
    return run(statement);
  });
  transaction.mockImplementation(async request => {
    const result = await inTransaction(request);
    if (append && deletedSpans) {
      append = false;
      await database.db.exec({ sql: `INSERT INTO spans(app,scenario,"commit",span_id,kind,name,started_at)
        VALUES ('test','unit','abc','new','operation','work',2)` });
    }
    return result;
  });
  transaction.mockClear();
  await expect(store.clear({})).resolves.toEqual({ removed: 130 });
  expect(await database.db.query({ sql: 'SELECT span_id FROM spans' })).toEqual([{ span_id: 'new' }]);
  expect(transaction.mock.calls.length).toBeGreaterThan(1);
  expect(exec.mock.calls.some(([statement]) => /^VACUUM\b/i.test(statement.sql))).toBe(false);
  await store.close({});
});


it('preserves a span inserted through another connection with a reused rowid', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-clear-'));
  const path = join(folder, 'trace.sqlite');
  try {
    using writer = openTestTraceDatabase(path);
    using other = openTestTraceDatabase(path);
    const store = createSqliteTraceStore({ tags, path, open: () => writer.db });
    await store.open();
    await writer.db.exec({ sql: `WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 102)
      INSERT INTO spans(app,scenario,"commit",span_id,kind,name,started_at)
      SELECT 'test','unit','abc',printf('%d',i),'operation','work',1 FROM ids` });
    let afterFirstDelete = false;
    let replaced = false;
    const run = writer.db.run;
    const transaction = writer.db.transaction;
    vi.spyOn(writer.db, 'run').mockImplementation(statement => {
      if (statement.sql.startsWith('DELETE FROM spans')) afterFirstDelete = true;
      return run(statement);
    });
    vi.spyOn(writer.db, 'transaction').mockImplementation(async request => {
      const result = await transaction(request);
      if (afterFirstDelete && !replaced) {
        replaced = true;
        await other.db.exec({ sql: `DELETE FROM spans WHERE rowid = 102;
          INSERT INTO spans(app,scenario,"commit",span_id,kind,name,started_at)
          VALUES ('test','unit','abc','fresh','operation','work',1)` });
        expect(await other.db.query({ sql: "SELECT rowid FROM spans WHERE span_id = 'fresh'" })).toEqual([{ rowid: 102 }]);
      }
      return result;
    });
    try {
      await expect(store.clear({})).resolves.toEqual({ removed: 101 });
      expect(await other.db.query({ sql: 'SELECT span_id FROM spans' })).toEqual([{ span_id: 'fresh' }]);
    } finally {
      await store.close({});
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it('removes the facts of an error before the error, so a clear that is cut short leaves none behind', async () => {
  using database = openTestTraceDatabase();
  const store = createSqliteTraceStore({ tags, path: ':memory:', open: () => database.db });
  store.recordError({ errorId: 'failed', operation: 'save', message: 'failed', occurredAt: 1, thrown: new Error('failed') });
  await store.flush({});
  const count = (table: string) => Number(database.sqlite.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count);
  expect(count('error_facts')).toBe(1);
  await expect(clearTrace(database.db, {}, () => {}, undefined, () => count('error_facts') > 0)).rejects.toThrow('Clearing recorded data stopped');
  expect(count('error_facts')).toBe(0);
  expect(count('errors')).toBe(1);
  await store.close({});
});
