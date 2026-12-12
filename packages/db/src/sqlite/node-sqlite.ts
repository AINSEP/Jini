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

export { loadNodeSqlite, NodeSqliteUnavailableError } from '../shared/node-sqlite.js';

function positional(bindings: SqliteBinding[]): SqliteBinding[] {
  // The builtin also accepts named objects. Keep this adapter positional for JS callers too.
  for (const binding of bindings) {
    if (binding !== null && typeof binding === 'object' && !ArrayBuffer.isView(binding)) {
      throw new TypeError('SQLite bindings must be positional values');
    }
  }
  return bindings;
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
