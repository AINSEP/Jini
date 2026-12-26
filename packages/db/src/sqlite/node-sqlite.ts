import type { DatabaseSync } from 'node:sqlite';

type SqliteBinding = null | number | bigint | string | Uint8Array;
type SqliteRow = Record<string, SqliteBinding>;

export interface NodeSqliteStatement {
  all(...bindings: SqliteBinding[]): SqliteRow[];
  get(...bindings: SqliteBinding[]): SqliteRow | undefined;
  run(...bindings: SqliteBinding[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  iterate(...bindings: SqliteBinding[]): IterableIterator<SqliteRow>;
}

/** An owned synchronous handle over Node's builtin, not a legacy SqliteClient. */
export interface NodeSqliteConnection {
  readonly filePath: string;
  exec(sql: string): void;
  prepare(sql: string): NodeSqliteStatement;
  close(): void;
}

export class NodeSqliteUnavailableError extends Error {
  readonly code = 'NODE_SQLITE_UNAVAILABLE';

  constructor() {
    const node = typeof process === 'undefined' ? undefined : process.versions?.node;
    super(`SQLite could not start. ${node === undefined ? 'This runtime' : `Node ${node}`} has no built-in node:sqlite. Use Node 22.13 or later, or pass an open function for a driver such as better-sqlite3.`);
    this.name = 'NodeSqliteUnavailableError';
  }
}

function positional(bindings: SqliteBinding[]): SqliteBinding[] {
  // The builtin also accepts named objects. Keep this adapter positional for JS callers too.
  for (const binding of bindings) {
    if (binding !== null && typeof binding === 'object' && !ArrayBuffer.isView(binding)) {
      throw new TypeError('SQLite bindings must be positional values');
    }
  }
  return bindings;
}

export function loadNodeSqlite(): typeof DatabaseSync {
  // An import of the SQLite entry or a call with an injected opener must not load the builtin.
  const sqlite = sqliteBuiltin();
  if (typeof sqlite?.DatabaseSync !== 'function') throw new NodeSqliteUnavailableError();
  return sqlite.DatabaseSync;
}

export function wrapNodeSqlite(db: DatabaseSync, filePath: string): NodeSqliteConnection {
  return {
    filePath,
    exec: (sql) => db.exec(sql),
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        all: (...bindings) => statement.all(...positional(bindings)),
        get: (...bindings) => statement.get(...positional(bindings)),
        run: (...bindings) => statement.run(...positional(bindings)),
        iterate: (...bindings) => statement.iterate(...positional(bindings)),
      };
    },
    close: () => db.close(),
  };
}

/** Privileged SQL surfaces must detect the enforcement API in the actual process. */
export function requireSqliteAuthorizer(): NonNullable<ReturnType<typeof sqliteBuiltin>> {
  const sqlite = sqliteBuiltin();
  if (typeof sqlite?.DatabaseSync?.prototype.setAuthorizer !== 'function') {
    throw new Error("SQLite SQL access is unavailable because this runtime lacks node:sqlite DatabaseSync.setAuthorizer (Node 24.10 or newer).");
  }
  return sqlite;
}

function sqliteBuiltin() {
  return typeof process === 'undefined' ? undefined : process.getBuiltinModule?.('node:sqlite');
}

/** Configure an owned native handle, closing it if a setup pragma fails. */
export function openConfiguredNodeSqlite(filePath: string, options: NonNullable<ConstructorParameters<typeof DatabaseSync>[1]>, pragmas: readonly string[]): DatabaseSync {
  const Database = loadNodeSqlite();
  const db = new Database(filePath, options);
  try {
    for (const pragma of pragmas) db.exec(`PRAGMA ${pragma}`);
    return db;
  } catch (error) {
    try { db.close(); } catch { /* Preserve the pragma error. */ }
    throw error;
  }
}
