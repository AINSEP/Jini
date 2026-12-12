import { pathToFileURL } from 'node:url';
import type { SqliteOpenOptions } from '@jini-ai/core/contracts/storage';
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

export function openNodeSqliteClient(filePath: string, options: SqliteOpenOptions & { timeout?: number } = {}) {
  const memory = filePath === ':memory:' || filePath === '';
  if (memory && options.readonly) throw new TypeError('Cannot open an in-memory SQLite database readonly');
  const Database = loadNodeSqlite();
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
    close: () => mapped(() => db.close()),
  };
}
