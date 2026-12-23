import type { SqliteTraceDatabase, SqliteTraceRow, SqlValue } from './contract.js';
import type { DatabaseSync } from 'node:sqlite';
import { validateTraceSchemaVersion } from './schema.js';

type TraceConnection = Pick<DatabaseSync, 'exec' | 'close'> & {
  prepare(sql: string): { get(): { user_version?: unknown } | undefined };
};

export function checkTraceSchema(db: { prepare(sql: string): { get(): unknown } }): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: unknown } | undefined;
  validateTraceSchemaVersion(row?.user_version);
}

/** Turn on WAL before returning an open database to the trace provider. */
export function enableTraceWal(db: TraceConnection, { validateSchema = true }: { validateSchema?: boolean } = {}): void {
  try {
    // Switching journal modes writes to the file header, so refuse unsupported schemas first.
    if (validateSchema) checkTraceSchema(db);
    db.exec('PRAGMA journal_mode = WAL');
  } catch (error) {
    // Cleanup can also fail. Keep the original storage diagnosis first.
    try { db.close(); }
    catch { /* Preserve the WAL setup error even when closing fails. */ }
    throw error;
  }
}

interface TraceDriver {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: SqlValue[]): { changes: number | bigint };
    all(...params: SqlValue[]): readonly SqliteTraceRow[];
  };
  inTransaction(): boolean;
  close(): void;
}

async function transaction<T>(db: TraceDriver, work: () => T | Promise<T>): Promise<T> {
  // Take the write lock before starting work so another process can wait on busy_timeout.
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = await work();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    // Some SQLite errors already roll back the transaction.
    if (db.inTransaction()) {
      try { db.exec('ROLLBACK'); }
      catch (rollback) {
        // Preserve the caller's diagnostic while retaining both failures for inspection.
        const message = error instanceof AggregateError ? error.message : 'Could not roll back SQLite tracing.';
        throw new AggregateError([error, rollback], message);
      }
    }
    throw error;
  }
}

export function adaptTraceDriver(db: TraceDriver) {
  return {
    exec: ({ sql }) => { db.exec(sql); },
    run: ({ sql, params = [] }) => Number(db.prepare(sql).run(...params).changes),
    query: ({ sql, params = [] }) => db.prepare(sql).all(...params),
    transaction: ({ work }) => transaction(db, work),
    close: () => db.close(),
  } satisfies SqliteTraceDatabase;
}
