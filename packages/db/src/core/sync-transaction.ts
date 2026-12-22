import { randomUUID } from "node:crypto";

/** A synchronous connection from node:sqlite or better-sqlite3. */
export interface SyncSqliteConnection {
  exec(sql: string): unknown;
  readonly isTransaction?: boolean;
  readonly inTransaction?: boolean;
}

type TransactionMode = "immediate" | "deferred" | "savepoint";

/** Open a write transaction, or contain a nested failure in a SQLite savepoint. */
export function withSyncSqliteTransaction<T>(
  { db, work }: { db: SyncSqliteConnection; work: () => T },
  { mode = "immediate" }: { mode?: TransactionMode } = {},
): T {
  const active = () => db.isTransaction ?? db.inTransaction;
  // Preserve a caller-owned transaction and isolate errors that its caller catches.
  const nested = mode === "savepoint" || active() === true;
  const begin = mode === "deferred" ? "BEGIN" : "BEGIN IMMEDIATE";
  // Generate a SQL-safe identifier so host and nested savepoints cannot shadow one another.
  const name = `jini_sync_${randomUUID().replaceAll("-", "")}`;
  db.exec(nested ? `SAVEPOINT ${name}` : begin);
  try {
    const result = work();
    // A pending callback would escape the transaction and could commit only part of its work.
    if (typeof (result as PromiseLike<unknown> | null | undefined)?.then === "function") {
      throw new TypeError("SQLite transaction work must be synchronous.");
    }
    db.exec(nested ? `RELEASE ${name}` : "COMMIT");
    return result;
  } catch (error) {
    rollback({ db, error, name, nested, active: active() });
    throw error;
  }
}

function rollback({ db, error, name, nested, active }: {
  db: SyncSqliteConnection; error: unknown; name: string; nested: boolean; active: boolean | undefined;
}): void {
  // A statement using ON CONFLICT ROLLBACK may have ended the entire transaction.
  if (active === false) return;
  try {
    db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
  } catch (cleanupError) {
    throw new AggregateError([error, cleanupError], "SQLite transaction and rollback failed.");
  }
}
