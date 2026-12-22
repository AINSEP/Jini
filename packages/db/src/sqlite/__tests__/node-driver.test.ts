import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { acquireSqliteLock, openNodeSqlite } from '../index.js';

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
