import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { openNodeSqliteClient as open } from '../../kernel/sqlite/node-client.js';
import { NodeSqliteUnavailableError } from '../../sqlite/node-sqlite.js';

function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), 'node-client-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'test #%.db');
}

it('preserves UNIQUE error detail and extended code', () => {
  const db = open(':memory:');
  onTestFinished(() => db.close());
  db.exec('CREATE TABLE t(i UNIQUE); INSERT INTO t VALUES(1)');
  expect(() => db.exec('INSERT INTO t VALUES(1)')).toThrow(expect.objectContaining({
    name: 'SqliteError', code: 'SQLITE_CONSTRAINT_UNIQUE', message: 'UNIQUE constraint failed: t.i',
  }));
});

it('refuses readonly writes', () => {
  const file = tempFile();
  open(file).close();
  const db = open(file, { readonly: true });
  onTestFinished(() => db.close());
  expect(() => db.exec('CREATE TABLE t(i)')).toThrow(expect.objectContaining({ code: 'SQLITE_READONLY' }));
});

it('requires an existing file without creating it', () => {
  const file = tempFile();
  const existing = () => open(file, { fileMustExist: true });
  expect(existing).toThrow(expect.objectContaining({ code: 'SQLITE_CANTOPEN' }));
  expect(existsSync(file)).toBe(false);
  open(file).close();
  const db = existing();
  expect(db.name).toBe(file);
  expect(db.open).toBe(true);
  db.close();
  expect(db.open).toBe(false);
});

it('rejects readonly memory', () => {
  expect(() => open(':memory:', { readonly: true })).toThrow(TypeError);
});

it('reports a missing builtin with the shared error', () => {
  const probe = vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined);
  onTestFinished(() => { probe.mockRestore(); });
  expect(() => open(':memory:')).toThrow(NodeSqliteUnavailableError);
  expect(probe).toHaveBeenCalledExactlyOnceWith('node:sqlite');
});

it.each([
  ['node:sqlite', () => open(':memory:')],
  ['better-sqlite3', () => new Database(':memory:')],
] as const)('%s supports array, spread, BLOB, reader, iterate and pragma results', (_, connect) => {
  const db = connect();
  onTestFinished(() => { db.close(); });
  db.exec('CREATE TABLE t(i, b)');
  const insert = db.prepare('INSERT INTO t VALUES (?, ?)');
  const bytes = Buffer.from([0, 255]);
  expect(insert.reader).toBe(false);
  expect(insert.run([1, bytes]).changes).toBe(1);
  expect(insert.run(2, bytes).lastInsertRowid).toBe(2);
  const read = db.prepare('SELECT * FROM t ORDER BY i');
  expect(read.reader).toBe(true);
  const rows = [{ i: 1, b: bytes }, { i: 2, b: bytes }];
  expect(read.all()).toStrictEqual(rows);
  expect([...read.iterate()]).toStrictEqual(rows);
  expect(read.get()).toStrictEqual(rows[0]);
  expect(db.pragma('busy_timeout')).toEqual([{ timeout: 5000 }]);
  expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
});

it('normalizes boolean bindings in arrays, spread and named objects', () => {
  const db = open(':memory:');
  onTestFinished(() => db.close());
  const read = db.prepare('SELECT ? AS a, ? AS b');
  expect(read.get([true, false])).toEqual({ a: 1, b: 0 });
  expect(read.get(false, true)).toEqual({ a: 0, b: 1 });
  expect(db.prepare('SELECT :flag AS v').get({ flag: true })).toEqual({ v: 1 });
});

it('rolls back a nested savepoint while preserving the outer write', () => {
  const db = open(':memory:');
  onTestFinished(() => db.close());
  db.exec('CREATE TABLE t(i)');
  const nested = db.transaction(() => {
    db.exec('INSERT INTO t VALUES (2)');
    throw new Error('inner failure');
  });
  const outer = db.transaction((i: number) => {
    db.prepare('INSERT INTO t VALUES (?)').run(i);
    expect(nested).toThrow('inner failure');
    expect(db.inTransaction).toBe(true);
    return i;
  });
  expect(outer.deferred(1)).toBe(1);
  expect(db.prepare('SELECT * FROM t').all()).toEqual([{ i: 1 }]);
  expect(db.inTransaction).toBe(false);
});

it('takes the immediate write lock before running the callback', () => {
  const file = tempFile();
  const db = open(file);
  const other = open(file, { timeout: 0 });
  onTestFinished(() => { db.close(); other.close(); });
  db.transaction(() => {
    expect(() => other.exec('BEGIN IMMEDIATE')).toThrow(expect.objectContaining({ code: 'SQLITE_BUSY' }));
  }).immediate();
  other.exec('BEGIN IMMEDIATE; ROLLBACK');
});

it('rejects promises and resets transaction state after failure', () => {
  const db = open(':memory:');
  onTestFinished(() => db.close());
  const write = db.transaction(() => {
    db.exec('CREATE TABLE t(i)');
    return Promise.resolve();
  });
  expect(write.exclusive).toThrow('Transaction function cannot return a promise');
  expect(db.inTransaction).toBe(false);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name='t'").all()).toEqual([]);
});
