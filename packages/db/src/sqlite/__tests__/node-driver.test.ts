import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { acquireSqliteLock, openNodeSqlite } from '../index.js';

it('honours the read-only and must-exist options it is opened with', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sqlite-options-'));
  const file = join(dir, 'db.sqlite');
  try {
    expect(() => openNodeSqlite(file, { fileMustExist: true })).toThrow();
    expect(() => openNodeSqlite(file, { readonly: true })).toThrow();
    expect(existsSync(file)).toBe(false);
    openNodeSqlite(file).close();
    const db = openNodeSqlite(file, { readonly: true });
    try {
      expect(() => db.exec('CREATE TABLE entries (value INTEGER)')).toThrow(/readonly/);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('runs positional and named queries and exposes actual connection and transaction state', () => {
  const db = openNodeSqlite(':memory:');
  try {
    expect([db.name, db.memory, db.open, db.inTransaction]).toEqual([':memory:', true, true, false]);
    db.exec('CREATE TABLE entries (value INTEGER)');
    const insert = db.prepare('INSERT INTO entries VALUES (?)');
    expect(insert.reader).toBe(false);
    expect(insert.run([42])).toEqual({ changes: 1, lastInsertRowid: 1 });
    const find = db.prepare<{ value: number }, { value: number }>('SELECT value FROM entries WHERE value = :value');
    expect(find.reader).toBe(true);
    expect(find.get({ value: 42 })).toEqual({ value: 42 });
    expect(find.get({ value: 99 })).toBeUndefined();
    expect([...find.iterate({ value: 42 })]).toEqual([{ value: 42 }]);
    db.exec('SAVEPOINT caller');
    expect(db.inTransaction).toBe(true);
    db.exec('RELEASE caller');
    expect(db.inTransaction).toBe(false);
    expect(db.pragma('user_version', { simple: true })).toBe(0);
    expect(db.pragma('user_version')).toEqual([{ user_version: 0 }]);
  } finally {
    db.close();
  }
  expect(db.open).toBe(false);
});

it('commits all lock modes and rolls back a failed callback', () => {
  const db = openNodeSqlite(':memory:');
  try {
    db.exec('CREATE TABLE entries (value INTEGER)');
    const insert = db.transaction((value: number) => {
      expect(db.inTransaction).toBe(true);
      return db.prepare('INSERT INTO entries VALUES (?)').run(value).changes;
    });
    expect([insert(1), insert.deferred(2), insert.immediate(3), insert.exclusive(4)]).toEqual([1, 1, 1, 1]);
    const fail = db.transaction(() => {
      db.exec("INSERT INTO entries VALUES (5)");
      throw new Error('abort write');
    });
    expect(fail).toThrow('abort write');
    expect(db.inTransaction).toBe(false);
    expect(db.prepare('SELECT value FROM entries ORDER BY value').all()).toEqual([
      { value: 1 }, { value: 2 }, { value: 3 }, { value: 4 },
    ]);
  } finally {
    db.close();
  }
});

it('backs up to a separate database and releases an exclusive lock on request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sqlite-driver-'));
  const file = join(dir, 'db.sqlite');
  const copy = join(dir, 'copy.sqlite');
  const db = openNodeSqlite(file);
  try {
    expect(db.memory).toBe(false);
    db.exec('CREATE TABLE entries (value INTEGER); INSERT INTO entries VALUES (42)');
    const release = acquireSqliteLock(file);
    try {
      expect(() => db.prepare('SELECT value FROM entries').get()).toThrow(/locked/);
      expect(() => acquireSqliteLock(file)).toThrow(/locked/);
    } finally {
      release();
    }
    await db.backup(copy);
    const restored = openNodeSqlite(copy);
    try {
      expect(restored.prepare('SELECT value FROM entries').get()).toEqual({ value: 42 });
    } finally {
      restored.close();
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function withEntries(run: (db: ReturnType<typeof openNodeSqlite>, insert: (value: number) => void, values: () => number[]) => void): void {
  const db = openNodeSqlite(':memory:');
  try {
    db.exec('CREATE TABLE entries (value INTEGER)');
    const insert = db.prepare('INSERT INTO entries VALUES (?)');
    const select = db.prepare<[], { value: number }>('SELECT value FROM entries ORDER BY value');
    run(db, value => { insert.run([value]); }, () => select.all().map(row => row.value));
  } finally {
    db.close();
  }
}

it('commits both a nested transaction and its outer transaction', () => {
  withEntries((db, insert, values) => {
    db.transaction(() => {
      insert(1);
      db.transaction(() => insert(2))();
    })();
    expect(values()).toEqual([1, 2]);
    expect(db.inTransaction).toBe(false);
  });
});

it('undoes only the inner writes when the outer body catches the inner error', () => {
  withEntries((db, insert, values) => {
    db.transaction(() => {
      insert(1);
      expect(() => db.transaction(() => {
        insert(2);
        throw new Error('inner');
      })()).toThrow('inner');
      insert(3);
    })();
    expect(values()).toEqual([1, 3]);
  });
});

it('undoes everything and leaves no open transaction when the inner error is not caught', () => {
  withEntries((db, insert, values) => {
    expect(() => db.transaction(() => {
      insert(1);
      db.transaction(() => {
        insert(2);
        throw new Error('inner');
      })();
    })()).toThrow('inner');
    expect(db.inTransaction).toBe(false);
    expect(values()).toEqual([]);
  });
});

it('keeps the lock modes of a top-level transaction', () => {
  const directory = mkdtempSync(join(tmpdir(), 'node-driver-modes-'));
  const path = join(directory, 'db.sqlite');
  const db = openNodeSqlite(path);
  const other = openNodeSqlite(path);
  try {
    db.exec('CREATE TABLE entries (value INTEGER)');
    const read = () => other.prepare('SELECT value FROM entries').all();
    const write = () => { other.exec('BEGIN IMMEDIATE'); other.exec('ROLLBACK'); };
    db.transaction(() => {
      expect(write).not.toThrow();
    })();
    db.transaction(() => {
      expect(write).toThrow('database is locked');
      expect(read).not.toThrow();
    }).immediate();
    db.transaction(() => {
      expect(read).toThrow('database is locked');
    }).exclusive();
  } finally {
    other.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
