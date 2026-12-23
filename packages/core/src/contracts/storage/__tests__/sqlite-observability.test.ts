import { expect, it, vi } from 'vitest';
import { observeNativeSqlite, observeSqliteRows, type NativeSqliteObservability } from '../sqlite-observability.js';
import type { SqliteDb } from '../sqlite.js';

function recorder() {
  const ends: unknown[] = [];
  const trackDbQuery = vi.fn(() => ({ end: (outcome: unknown) => { ends.push(outcome); } }));
  return { ends, trackDbQuery, observability: { trackDbQuery } as unknown as NativeSqliteObservability };
}
const label = { operation: 'select', table: 'notes' };

it('records a row query once, when the last row has been read', () => {
  const { ends, observability } = recorder();
  const rows = observeSqliteRows({ label, work: () => [1, 2], observability });
  expect(rows.next().value).toBe(1);
  expect(ends).toEqual([]);
  expect([...rows]).toEqual([2]);
  expect(ends).toEqual([label]);
});

it('closes the driver cursor and the record when the reader stops early', () => {
  const { ends, observability } = recorder();
  const closed = vi.fn();
  function* cursor() { try { yield 1; yield 2; } finally { closed(); } }
  for (const row of observeSqliteRows({ label, work: cursor, observability })) { expect(row).toBe(1); break; }
  expect(closed).toHaveBeenCalledOnce();
  expect(ends).toEqual([label]);
});

it('reports a failed read by its driver codes only and rethrows the original', () => {
  const { ends, observability } = recorder();
  const failure = Object.assign(new Error("near 'ada@example.test'"), { code: 'SQLITE_BUSY', errcode: 5 });
  const work = (): Iterable<number> => ({ [Symbol.iterator]: () => ({ next: () => { throw failure; } }) });
  expect(() => [...observeSqliteRows({ label, work, observability })]).toThrow(failure);
  const [{ error }] = ends as [{ error: Error }];
  expect(error).toMatchObject({ message: 'SQLite operation failed', code: 'SQLITE_BUSY', errcode: 5 });
  expect(JSON.stringify(ends) + error.stack).not.toContain('ada@example.test');
});

it('records statements on their own, and a transaction as one with everything inside it', () => {
  const { ends, observability } = recorder();
  const statement = { reader: true, all: () => ['row'], get: () => 'row', run: () => ({ changes: 1, lastInsertRowid: 1 }), iterate: () => ['a', 'b'].values() };
  const native = { name: 'site.db', prepare: () => statement, transaction: (body: () => unknown) =>
    Object.assign(() => body(), { deferred: () => body(), immediate: () => body(), exclusive: () => body() }) };
  const db = observeNativeSqlite({ db: native as unknown as SqliteDb, tables: ['notes'] }, { observability });
  expect(observeNativeSqlite({ db, tables: [] }, { observability })).toBe(db);
  const read = db.prepare('SELECT * FROM notes');
  expect([...read.iterate()]).toEqual(['a', 'b']);
  expect(ends).toHaveLength(1);
  const work = db.transaction(() => { read.all(); return [...read.iterate()]; });
  expect(work.immediate()).toEqual(['a', 'b']);
  expect(ends).toHaveLength(2);
  expect(ends.at(-1)).toEqual({ operation: 'transaction' });
});
