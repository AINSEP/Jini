import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqliteSyncClient } from '@jini-ai/core/contracts/storage';
import Database from 'better-sqlite3';
import { sql } from 'kysely';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  openMemorySqliteKernel, openNodeSqliteClient, openSqliteFileKernel, sqliteConnectionOf, sqliteOps,
} from '../../kernel/sqlite/index.js';
import { openNodeSqliteClient as open } from '../../kernel/sqlite/node-client.js';
import { NodeSqliteUnavailableError } from '../../sqlite/node-sqlite.js';

function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), 'node-client-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'test #%.db');
}

it('preserves UNIQUE error detail and extended code', () => {
  const db = open(':memory:');
  onTestFinished(() => { db.close(); });
  db.exec('CREATE TABLE t(i UNIQUE); INSERT INTO t VALUES(1)');
  expect(() => db.exec('INSERT INTO t VALUES(1)')).toThrow(expect.objectContaining({
    name: 'SqliteError', code: 'SQLITE_CONSTRAINT_UNIQUE', message: 'UNIQUE constraint failed: t.i',
  }));
});

it('refuses readonly writes', () => {
  const file = tempFile();
  open(file).close();
  const db = open(file, { readonly: true });
  onTestFinished(() => { db.close(); });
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
  const db: SqliteSyncClient = connect();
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
  onTestFinished(() => { db.close(); });
  const read = db.prepare('SELECT ? AS a, ? AS b');
  expect(read.get([true, false])).toEqual({ a: 1, b: 0 });
  expect(read.get(false, true)).toEqual({ a: 0, b: 1 });
  expect(db.prepare('SELECT :flag AS v').get({ flag: true })).toEqual({ v: 1 });
});

it('rolls back a nested savepoint while preserving the outer write', () => {
  const db = open(':memory:');
  onTestFinished(() => { db.close(); });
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
  onTestFinished(() => { db.close(); });
  const write = db.transaction(() => {
    db.exec('CREATE TABLE t(i)');
    return Promise.resolve();
  });
  expect(write.exclusive).toThrow('Transaction function cannot return a promise');
  expect(db.inTransaction).toBe(false);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name='t'").all()).toEqual([]);
});

it('commits RETURNING, rolls back, searches FTS5, compacts and backs up through the kernel', async () => {
  const kernel = openSqliteFileKernel({ filePath: tempFile(), open });
  onTestFinished(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE t(i UNIQUE)`);
  await kernel.transaction(async () => {
    expect(await kernel.query(sql`INSERT INTO t VALUES(${true}) RETURNING i`)).toEqual([{ i: 1 }]);
  });
  await expect(kernel.transaction(async () => {
    await kernel.execute(sql`INSERT INTO t VALUES(2)`);
    await kernel.execute(sql`INSERT INTO t VALUES(1)`);
  })).rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT_UNIQUE' });
  expect(await kernel.query(sql`SELECT * FROM t`)).toEqual([{ i: 1 }]);
  await kernel.execute(sql`CREATE VIRTUAL TABLE docs USING fts5(body)`);
  await kernel.execute(sql`INSERT INTO docs VALUES('hello world')`);
  expect(await kernel.query(sql`SELECT body FROM docs WHERE docs MATCH 'hello'`)).toEqual([{ body: 'hello world' }]);
  await sqliteOps({ kernel }).compactAndVerify();
  const copy = tempFile();
  await kernel.backupTo(copy);
  const backup = openSqliteFileKernel({ filePath: copy, open }, { readOnly: true });
  onTestFinished(() => backup.close());
  expect(await backup.query(sql`SELECT * FROM t`)).toEqual([{ i: 1 }]);
  await expect(backup.execute(sql`DELETE FROM t`)).rejects.toMatchObject({ code: 'SQLITE_READONLY' });
});

it('reports memory and SQLITE_LOCKED while a kernel cursor is active', async () => {
  const kernel = openMemorySqliteKernel({ open });
  onTestFinished(() => kernel.close());
  const client = sqliteConnectionOf({ kernel })!;
  expect(client.memory).toBe(true);
  await kernel.execute(sql`CREATE TABLE t(i)`);
  await kernel.execute(sql`INSERT INTO t VALUES(1),(2)`);
  const cursor = client.prepare('SELECT * FROM t').iterate();
  expect(cursor.next().value).toEqual({ i: 1 });
  try {
    await expect(kernel.execute(sql`DROP TABLE t`)).rejects.toMatchObject({ code: 'SQLITE_LOCKED' });
  } finally { cursor.return?.(); }
});

it('reports SQLITE_BUSY through the kernel when another writer holds the file', async () => {
  const filePath = tempFile();
  const kernel = openSqliteFileKernel({ filePath, open });
  onTestFinished(() => kernel.close());
  await kernel.execute(sql`PRAGMA busy_timeout = 0`);
  const writer = open(filePath);
  onTestFinished(() => { writer.close(); });
  writer.exec('BEGIN IMMEDIATE');
  await expect(kernel.execute(sql`CREATE TABLE t(i)`)).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
});

it.each(['SQLITE_CORRUPT', 'SQLITE_NOTADB'])('reports %s through a kernel schema read', async (code) => {
  const filePath = tempFile();
  const db = open(filePath);
  db.exec('CREATE TABLE t(i)');
  db.close();
  const bytes = readFileSync(filePath);
  // Break either the schema b-tree page type or the database signature.
  bytes[code === 'SQLITE_CORRUPT' ? 100 : 0] = 0;
  writeFileSync(filePath, bytes);
  const kernel = openSqliteFileKernel({ filePath, open });
  onTestFinished(() => kernel.close());
  await expect(kernel.query(sql`SELECT * FROM sqlite_master`)).rejects.toMatchObject({ code });
});

it('reports SQLITE_CANTOPEN for a missing readonly kernel', () => {
  const filePath = tempFile();
  expect(() => openSqliteFileKernel({ filePath, open }, { readOnly: true }))
    .toThrow(expect.objectContaining({ code: 'SQLITE_CANTOPEN' }));
});

it.each([
  ['CHECK', 'INSERT INTO t VALUES (1, -1, NULL)'],
  ['FOREIGNKEY', 'INSERT INTO t VALUES (1, 1, 9)'],
  ['NOTNULL', 'INSERT INTO t VALUES (1, NULL, NULL)'],
  ['PRIMARYKEY', 'INSERT INTO t VALUES (0, 1, NULL)'],
  ['TRIGGER', 'INSERT INTO t VALUES (1, 99, NULL)'],
  ['ROWID', 'INSERT INTO other(rowid) VALUES (1)'],
  ['DATATYPE', "INSERT INTO t VALUES (1, 'abc', NULL)"],
])('preserves SQLITE_CONSTRAINT_%s in kernel writes', async (suffix, insert) => {
  const kernel = openMemorySqliteKernel({ open });
  onTestFinished(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE other(i)`);
  await kernel.execute(sql`INSERT INTO other VALUES(0)`);
  await kernel.execute(sql`CREATE TABLE t(id INTEGER PRIMARY KEY, n INTEGER NOT NULL CHECK(n>0), p INTEGER REFERENCES t(id)) STRICT`);
  await kernel.execute(sql`CREATE TRIGGER check_n BEFORE INSERT ON t WHEN new.n=99 BEGIN SELECT raise(ABORT, 'reserved'); END`);
  await kernel.execute(sql`INSERT INTO t VALUES (0, 1, NULL)`);
  await expect(kernel.execute(sql.raw(insert))).rejects.toMatchObject({ code: `SQLITE_CONSTRAINT_${suffix}` });
});

it('preserves SQL diagnostics and maps rejected online backups', async () => {
  const kernel = openMemorySqliteKernel({ open });
  onTestFinished(() => kernel.close());
  await expect(kernel.query(sql`SELECT * FROM missing`)).rejects.toMatchObject({
    code: 'SQLITE_ERROR', message: 'no such table: missing',
  });
  await expect(sqliteConnectionOf({ kernel })!.backup(join(tempFile(), 'missing.db')))
    .rejects.toMatchObject({ code: 'SQLITE_CANTOPEN', message: 'unable to open database file' });
});

it('filters only the SQLite experimental warning during an opted-in load', () => {
  // Recent Node 24 releases no longer warn. Replay the old diagnostic at
  // the real loader boundary, retaining the actual module and database.
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { openNodeSqliteClient } from './src/kernel/sqlite/node-client.ts';
    import assert from 'node:assert/strict';
    const load = process.getBuiltinModule;
    const emit = process.emitWarning;
    const warning = 'SQLite is an experimental feature and might change at any time';
    process.getBuiltinModule = (id) => {
      if (id === 'node:sqlite') {
        process.emitWarning(warning, 'ExperimentalWarning');
        process.emitWarning('Other SQLite diagnostic', 'ExperimentalWarning');
        process.emitWarning(warning, 'DeprecationWarning');
      }
      return load(id);
    };
    openNodeSqliteClient(':memory:', { suppressExperimentalWarning: true }).close();
    assert.equal(process.emitWarning, emit);
    openNodeSqliteClient(':memory:').close();
    assert.equal(process.emitWarning, emit);
  `], { encoding: 'utf8', cwd: new URL('../../../', import.meta.url) });
  expect(child.status, child.stderr).toBe(0);
  expect(child.stderr.match(/ExperimentalWarning: SQLite is an experimental feature/g)).toHaveLength(1);
  expect(child.stderr.match(/ExperimentalWarning: Other SQLite diagnostic/g)).toHaveLength(2);
  expect(child.stderr.match(/DeprecationWarning: SQLite is an experimental feature/g)).toHaveLength(2);
});

it('exports the opener from the SQLite kernel entry', () => {
  expect(openNodeSqliteClient).toBe(open);
});

it('maps size, capacity and rowid failures through the kernel', async () => {
  const kernel = openMemorySqliteKernel({ open });
  onTestFinished(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE t(i INTEGER PRIMARY KEY)`);
  await expect(kernel.execute(sql`INSERT INTO t VALUES ('invalid')`))
    .rejects.toMatchObject({ code: 'SQLITE_MISMATCH' });
  await expect(kernel.query(sql`SELECT length(zeroblob(2147483648))`))
    .rejects.toMatchObject({ code: 'SQLITE_TOOBIG' });
  await kernel.execute(sql`PRAGMA max_page_count=2`);
  await expect(kernel.execute(sql`CREATE TABLE extra(i)`)).rejects.toMatchObject({ code: 'SQLITE_FULL' });
});

it('maps a primary constraint without an extended result code', async () => {
  const kernel = openMemorySqliteKernel({ open });
  onTestFinished(() => kernel.close());
  await kernel.execute(sql`CREATE VIRTUAL TABLE docs USING fts5(body)`);
  await kernel.execute(sql`INSERT INTO docs(rowid, body) VALUES(1, 'first')`);
  await expect(kernel.execute(sql`INSERT INTO docs(rowid, body) VALUES(1, 'second')`))
    .rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT' });
});
