import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { SqliteOpenOptions, SqliteSyncClient } from '@jini-ai/core/contracts/storage';
import { loadNodeSqlite } from '../../sqlite/node-sqlite.js';

// Node exposes numeric SQLite result codes. Preserve extended constraints and
// fall back to the low byte so lock and corruption handlers recognize variants.
const primary = [
  'OK', 'ERROR', 'INTERNAL', 'PERM', 'ABORT', 'BUSY', 'LOCKED', 'NOMEM',
  'READONLY', 'INTERRUPT', 'IOERR', 'CORRUPT', 'NOTFOUND', 'FULL', 'CANTOPEN',
  'PROTOCOL', 'EMPTY', 'SCHEMA', 'TOOBIG', 'CONSTRAINT', 'MISMATCH', 'MISUSE',
  'NOLFS', 'AUTH', 'FORMAT', 'RANGE', 'NOTADB', 'NOTICE', 'WARNING',
];
const extended = new Map([
  [275, 'CONSTRAINT_CHECK'], [787, 'CONSTRAINT_FOREIGNKEY'],
  [1299, 'CONSTRAINT_NOTNULL'], [1555, 'CONSTRAINT_PRIMARYKEY'],
  [1811, 'CONSTRAINT_TRIGGER'], [2067, 'CONSTRAINT_UNIQUE'],
  [2579, 'CONSTRAINT_ROWID'], [3091, 'CONSTRAINT_DATATYPE'],
]);

function rethrow(error: unknown): never {
  if (error && typeof error === 'object' && 'errcode' in error && typeof error.errcode === 'number') {
    const name = extended.get(error.errcode) ?? primary[error.errcode & 255];
    if (name) Object.assign(error, { name: 'SqliteError', code: `SQLITE_${name}` });
  }
  throw error;
}

function mapped<T>(operation: () => T): T {
  try { return operation(); } catch (error) { rethrow(error); }
}

function binding(value: unknown): SQLInputValue {
  if (typeof value === 'boolean') return Number(value);
  if (Buffer.isBuffer(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return value as SQLInputValue;
}

function bindings(params: unknown[]): SQLInputValue[] {
  const values = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  const first = values[0];
  if (first && typeof first === 'object' && !ArrayBuffer.isView(first)) {
    // Node accepts a named object before positional values via a separate overload.
    const named = Object.fromEntries(Object.entries(first).map(([k, v]) => [k, binding(v)]));
    return [named, ...values.slice(1).map(binding)] as SQLInputValue[];
  }
  return values.map(binding);
}

function row(values: Record<string, SQLOutputValue>) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) =>
    [key, value instanceof Uint8Array ? Buffer.from(value) : value]));
}

function prepare(db: DatabaseSync, source: string) {
  const statement = mapped(() => db.prepare(source));
  return {
    get reader() { return mapped(() => statement.columns().length > 0); },
    all: (...params: unknown[]) => mapped(() => statement.all(...bindings(params)).map(row)),
    get(...params: unknown[]) {
      const result = mapped(() => statement.get(...bindings(params)));
      return result && row(result);
    },
    run: (...params: unknown[]) => mapped(() => statement.run(...bindings(params))),
    *iterate(...params: unknown[]) {
      // SQLite can fail while stepping, long after the iterator was created.
      try {
        for (const result of statement.iterate(...bindings(params))) yield row(result);
      } catch (error) { rethrow(error); }
    },
  };
}

function transaction<Args extends unknown[], Result>(db: DatabaseSync, body: (...args: Args) => Result) {
  const mode = (begin: string) => (...args: Args): Result => {
    const nested = db.isTransaction;
    const exec = (sql: string) => mapped(() => db.exec(sql));
    exec(nested ? 'SAVEPOINT jini_nested' : begin);
    try {
      const result = body(...args);
      if (typeof (result as { then?: unknown } | null)?.then === 'function') {
        throw new TypeError('Transaction function cannot return a promise');
      }
      exec(nested ? 'RELEASE jini_nested' : 'COMMIT');
      return result;
    } catch (error) {
      // A conflict may already have rolled back the whole transaction.
      if (db.isTransaction) {
        exec(nested ? 'ROLLBACK TO jini_nested; RELEASE jini_nested' : 'ROLLBACK');
      }
      throw error;
    }
  };
  return Object.assign(mode('BEGIN'), {
    deferred: mode('BEGIN DEFERRED'), immediate: mode('BEGIN IMMEDIATE'), exclusive: mode('BEGIN EXCLUSIVE'),
  });
}

function loadBuiltin(suppress = false) {
  if (!suppress || typeof process === 'undefined') return loadNodeSqlite();
  // Older Node versions emit this synchronously on first load. Only intercept
  // that call, restoring the host's handler even when the builtin is missing.
  const emit = process.emitWarning;
  process.emitWarning = (...args: unknown[]) => {
    if (args[0] === 'SQLite is an experimental feature and might change at any time'
      && args[1] === 'ExperimentalWarning') return;
    Reflect.apply(emit, process, args);
  };
  try { return loadNodeSqlite(); } finally { process.emitWarning = emit; }
}

export function openNodeSqliteClient(
  filePath: string,
  options: SqliteOpenOptions & { timeout?: number; suppressExperimentalWarning?: boolean } = {},
): SqliteSyncClient {
  const memory = filePath === ':memory:' || filePath === '';
  if (memory && options.readonly) throw new TypeError('Cannot open an in-memory SQLite database readonly');
  const { DatabaseSync: Database, backup } = loadBuiltin(options.suppressExperimentalWarning);
  // SQLite itself must check existence at open time to avoid a check/create race.
  const path = options.fileMustExist && !options.readonly && !memory
    ? `${pathToFileURL(filePath).href}?mode=rw` : filePath;
  const db = mapped(() => new Database(path, {
    readOnly: options.readonly ?? false, timeout: options.timeout ?? 5000,
  }));
  return {
    name: filePath,
    memory,
    get open() { return db.isOpen; },
    get inTransaction() { return db.isTransaction; },
    exec: (source: string) => mapped(() => db.exec(source)),
    prepare: ((source: string) => prepare(db, source)) as SqliteSyncClient['prepare'],
    pragma(source: string, { simple = false } = {}) {
      const statement = prepare(db, `PRAGMA ${source}`);
      return simple ? Object.values(statement.get() ?? {})[0] : statement.all();
    },
    transaction<Args extends unknown[], Result>(body: (...args: Args) => Result) {
      return transaction(db, body);
    },
    async backup(destination) {
      try { return await backup(db, destination); } catch (error) { rethrow(error); }
    },
    close: () => mapped(() => db.close()),
  };
}
