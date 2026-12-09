import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { NodeSqliteUnavailableError, openSqliteConnection } from '../../sqlite/index.js';

const filePath = ':memory:';
const options = { pragmas: [] };
const adapters = [
  { name: 'node:sqlite', open: () => openSqliteConnection({ filePath }, options) },
  {
    name: 'better-sqlite3',
    open: () => openSqliteConnection({
      filePath,
      open: ({ filePath }, settings) => new Database(filePath, settings),
    }, options),
  },
];

describe.each(adapters)('$name opener conformance', ({ open }) => {
  let db: ReturnType<typeof open>;
  let cleanup: (() => void) | undefined;

  beforeEach(() => {
    db = open();
    cleanup = () => { db.close(); };
    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT)');
  });

  afterEach(() => {
    const close = cleanup;
    cleanup = undefined;
    close?.();
  });

  it('binds positional arguments and distinguishes null from a missing row', () => {
    const insert = db.prepare('INSERT INTO items (id, label) VALUES (?, ?)');
    expect(insert.run(1, 'one ?')).toEqual({ changes: 1, lastInsertRowid: 1 });
    insert.run(2, null);
    const read = db.prepare('SELECT label FROM items WHERE id = ?');
    expect(read.get(2)).toEqual({ label: null });
    expect(read.get(3)).toBeUndefined();
    const readRange = db.prepare('SELECT label FROM items WHERE id BETWEEN ? AND ? ORDER BY id');
    expect(readRange.all(1, 2)).toEqual([{ label: 'one ?' }, { label: null }]);
    expect(readRange.all(3, 4)).toEqual([]);
  });

  it('reads safe integers as numbers and BLOBs as unchanged bytes by default', () => {
    const query = db.prepare("SELECT 9007199254740991 AS amount, X'0080FF' AS payload");
    const row = query.get() as { amount: unknown; payload: Uint8Array };
    expect(row.amount).toBe(Number.MAX_SAFE_INTEGER);
    expect(row.payload).toBeInstanceOf(Uint8Array);
    expect(Array.from(row.payload)).toEqual([0, 128, 255]);
  });

  it('rolls back a savepoint without rolling back or committing the outer transaction', () => {
    db.exec("INSERT INTO items VALUES (1, 'committed'); BEGIN; INSERT INTO items VALUES (2, 'outer')");
    db.exec("SAVEPOINT nested_write; INSERT INTO items VALUES (3, 'inner')");
    db.exec('ROLLBACK TO SAVEPOINT nested_write; RELEASE SAVEPOINT nested_write');
    const ids = db.prepare('SELECT id FROM items ORDER BY id');
    expect(ids.all()).toEqual([{ id: 1 }, { id: 2 }]);
    db.exec('ROLLBACK');
    expect(ids.all()).toEqual([{ id: 1 }]);
  });

  it.each(['exhaustion', 'early return', 'throw'] as const)(
    'releases the iterator on %s so the statement can run again and the database can close',
    (exit) => {
      db.exec("INSERT INTO items VALUES (1, 'one'), (2, 'two'), (3, 'three')");
      const select = db.prepare('SELECT id FROM items WHERE id > ? ORDER BY id');
      const seen: unknown[] = [];
      const failure = new Error('consumer stopped');
      const consume = () => {
        for (const row of select.iterate(1)) {
          seen.push(row);
          if (exit === 'early return') break;
          if (exit === 'throw') throw failure;
        }
      };
      if (exit === 'throw') expect(consume).toThrow(failure);
      else consume();
      expect(seen).toEqual(exit === 'exhaustion' ? [{ id: 2 }, { id: 3 }] : [{ id: 2 }]);
      db.prepare('INSERT INTO items VALUES (?, ?)').run(4, 'four');
      expect(select.all(2)).toEqual([{ id: 3 }, { id: 4 }]);
      db.close();
      cleanup = undefined;
      expect(() => db.exec('SELECT 1')).toThrow();
    },
  );
});

it('classifies an unavailable builtin and never probes it for an injected opener', () => {
  const probe = vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined);
  onTestFinished(() => { probe.mockRestore(); });
  const client = new Database(filePath);
  onTestFinished(() => { client.close(); });
  const open = vi.fn(() => client);
  expect(openSqliteConnection({ filePath, open }, options)).toBe(client);
  expect(open).toHaveBeenCalledWith({ filePath }, {});
  expect(probe).not.toHaveBeenCalled();

  expect(() => openSqliteConnection({ filePath }, options)).toThrow(NodeSqliteUnavailableError);
  expect(probe).toHaveBeenCalledExactlyOnceWith('node:sqlite');
});

it('keeps Node open, pragma and SQL errors distinct from an unavailable builtin', () => {
  expect(() => openSqliteConnection({ filePath: '.' }, options)).toThrow(/unable to open/i);
  const sqlite = process.getBuiltinModule('node:sqlite');
  const close = vi.spyOn(sqlite.DatabaseSync.prototype, 'close');
  onTestFinished(() => { close.mockRestore(); });
  expect(() => openSqliteConnection({ filePath }, { pragmas: [')'] })).toThrow(/syntax error/i);
  expect(close).toHaveBeenCalledTimes(1);
  const db = openSqliteConnection({ filePath }, options);
  onTestFinished(() => { db.close(); });
  expect(() => db.prepare('SELECT FROM')).toThrow(/syntax error/i);
});
