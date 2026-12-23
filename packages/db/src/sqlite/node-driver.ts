import { resolve } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { SqliteDb, SqliteOpenOptions, SqliteSyncStatement, SqliteSyncTransaction } from '@jini-ai/core/contracts/storage';
import { withSyncSqliteTransaction } from '../core/sync-transaction.js';
import { loadNodeSqlite } from './node-sqlite.js';

export function bindings(values: unknown[]): SQLInputValue[] {
  // A named binding object goes through this assertion unchanged. Node checks binding types.
  // Query builders supply a single positional array while raw statements use spread values.
  return values.length === 1 && Array.isArray(values[0]) ? values[0] as SQLInputValue[] : values as SQLInputValue[];
}

function prepare(db: DatabaseSync, sql: string): SqliteSyncStatement {
  const statement = db.prepare(sql);
  return {
    reader: statement.columns().length !== 0,
    all: (...values) => statement.all(...bindings(values)),
    get: (...values) => statement.get(...bindings(values)),
    run: (...values) => statement.run(...bindings(values)),
    iterate: (...values) => statement.iterate(...bindings(values)),
  };
}

export function transaction<Args extends unknown[], Result>(
  db: DatabaseSync, body: (...args: Args) => Result,
): SqliteSyncTransaction<Args, Result> {
  const scoped = (mode: 'DEFERRED' | 'IMMEDIATE' | 'EXCLUSIVE') => (...args: Args): Result => {
    // SQLite cannot BEGIN twice. Like better-sqlite3, a nested call is a savepoint and ignores the mode.
    if (db.isTransaction) return withSyncSqliteTransaction({ db, work: () => body(...args) }, { mode: 'savepoint' });
    db.exec('BEGIN ' + mode);
    try {
      const result = body(...args);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      // SQLite may already have rolled back on an ON CONFLICT ROLLBACK constraint.
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  };
  const deferred = scoped('DEFERRED');
  return Object.assign(deferred, { deferred, immediate: scoped('IMMEDIATE'), exclusive: scoped('EXCLUSIVE') });
}

/** Open the native handle. SQLite itself enforces both options, so no file appears between a check and the open. */
export function openNodeDatabase(name: string, { readonly = false, fileMustExist = false }: SqliteOpenOptions = {}): DatabaseSync {
  const Database = loadNodeSqlite();
  const memory = name === ':memory:' || name === '';
  if (memory && readonly) throw new TypeError('In-memory and temporary databases cannot be readonly');
  if (readonly) return new Database(name, { readOnly: true });
  return new Database(fileMustExist && !memory ? `${pathToFileURL(resolve(name)).href}?mode=rw` : name);
}

/** Open an owned Node SQLite handle implementing the synchronous database driver contract. */
export function openNodeSqlite(name: string, options: SqliteOpenOptions = {}): SqliteDb {
  const db = openNodeDatabase(name, options);
  return {
    name,
    memory: db.location() === null,
    get open() { return db.isOpen; },
    get inTransaction() { return db.isTransaction; },
    exec: source => db.exec(source),
    prepare: ((source: string) => prepare(db, source)) as SqliteDb['prepare'],
    pragma(source, options) {
      const rows = db.prepare('PRAGMA ' + source).all();
      return options?.simple ? Object.values(rows[0] ?? {})[0] : rows;
    },
    transaction: body => transaction(db, body),
    backup: async destination => {
      const { backup } = await import('node:sqlite');
      return backup(db, destination);
    },
    close: () => db.close(),
  };
}

/** Hold an exclusive lock until the returned release function is called. */
export function acquireSqliteLock(path: string): () => void {
  const db = openNodeSqlite(path);
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    throw error;
  }
  return () => db.close();
}
