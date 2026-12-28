import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { SqliteTraceDatabase, SqliteTraceRow, SqlValue } from './contract.js';
import { Worker } from 'node:worker_threads';
import type { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { TRACE_FILE_SQL, validateTraceFile } from './schema.js';

import { COMPATIBILITY_EXISTS, COMPATIBILITY_SQL, validateCompatibility, type TraceAccess } from './trace-compatibility.js';

type TraceConnection = Pick<DatabaseSync, 'exec' | 'close'> & {
  prepare(sql: string): { get(): { user_version?: unknown } | undefined };
};

export function checkTraceSchema(db: { prepare(sql: string): { get(): unknown } }, access: TraceAccess): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: unknown } | undefined;
  const minimums = row?.user_version && db.prepare(COMPATIBILITY_EXISTS).get() ? db.prepare(COMPATIBILITY_SQL).get() : undefined;
  validateCompatibility(row?.user_version, minimums, access);
}

export function checkTraceFile(db: { prepare(sql: string): { get(): unknown } }): void {
  validateTraceFile(db.prepare(TRACE_FILE_SQL).get());
}

/** Closing a writable handle can checkpoint a pending WAL and change an unsupported file. So a file
 * with one is checked through a read-only connection before any writable one opens it. */
export function checkPendingWal(
  { path, openReader }: { path: string; openReader: () => { prepare(sql: string): { get(): unknown }; close(): unknown } },
  { validateSchema = true }: { validateSchema?: boolean } = {},
): void {
  // A leftover WAL with no database beside it has nothing to protect.
  if (!existsSync(`${path}-wal`) || !existsSync(path)) return;
  const reader = openReader();
  try {
    checkTraceFile(reader);
    if (validateSchema) checkTraceSchema(reader, 'writer');
  } finally {
    reader.close();
  }
}

/** Turn on WAL before returning an open database to the trace provider. */
export function enableTraceWal(db: TraceConnection, { validateSchema = true }: { validateSchema?: boolean } = {}): void {
  try {
    // Switching journal modes writes to the file header, so refuse unsupported schemas first.
    // Another program's database is refused even when the schema check is left to the provider.
    checkTraceFile(db);
    if (validateSchema) checkTraceSchema(db, 'writer');
    db.exec('PRAGMA journal_mode = WAL');
    // No sync on each commit: it ran on the app's thread. In WAL mode a killed process still loses
    // nothing committed; only a power loss can lose the last commits.
    db.exec('PRAGMA synchronous = NORMAL');
    // The writer checkpoints when it is idle. This limit, above SQLite's 1,000 pages, bounds the log of
    // an app that never pauses without a checkpoint inside every few hundred commits.
    db.exec('PRAGMA wal_autocheckpoint = 4000');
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

// This script travels with the provider bundle. The path and statement are passed as data.
const INDEX_WORKER = `
  async function build() {
    const { workerData } = await import('node:worker_threads');
    const { createRequire } = await import('node:module');
    const { path, driver, sql } = workerData;
    const require = createRequire(path);
    const Database = driver === 'node:sqlite' ? require(driver).DatabaseSync : require(driver);
    const db = new Database(path, { timeout: 5000 });
    try { db.exec(sql); } finally { db.close(); }
  }
  build().catch(error => queueMicrotask(() => { throw error; }));
`;

async function buildIndexOffThread({ path, resolveDriver, sql }: { path: string; resolveDriver: () => string; sql: string }): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      // SQLite still needs a write lock, but sorting existing spans does not occupy the host thread.
      const worker = new Worker(INDEX_WORKER, { eval: true, workerData: { path, driver: resolveDriver(), sql } });
      worker.once('error', reject);
      worker.once('exit', code => {
        if (code === 0) resolve();
        else reject(new Error('SQLite index worker exited with code ' + code));
      });
    });
  } catch {
    // This index accelerates lookup. Queries can still run and a later open can retry.
    createConsoleLogger({ prefix: '' }).warn({ message: 'Could not build the optional SQLite trace index.' });
  }
}

const CACHED_STATEMENTS = 128;

/** Preparing a write again for every record cost more than running it. Values are always bound, so the
 * texts are few; a column left out or a longer list makes a new one, so the least recently used is let
 * go past the limit. */
function createStatementCache(db: TraceDriver) {
  const statements = new Map<string, ReturnType<TraceDriver['prepare']>>();
  return {
    get(sql: string) {
      const statement = statements.get(sql) ?? db.prepare(sql);
      // A map keeps insertion order, so inserting again makes this the newest.
      statements.delete(sql);
      statements.set(sql, statement);
      if (statements.size > CACHED_STATEMENTS) statements.delete(statements.keys().next().value!);
      return statement;
    },
    clear: () => statements.clear(),
  };
}

export function adaptTraceDriver(db: TraceDriver, optional: { indexWorker?: { path: string; resolveDriver: () => string } } = {}) {
  const settings = optional.indexWorker;
  const writes = createStatementCache(db);
  return {
    ...(settings === undefined ? {} : { buildIndex: ({ sql }: { sql: string }) => buildIndexOffThread({ ...settings, sql }) }),
    exec: ({ sql }) => { db.exec(sql); },
    run: ({ sql, params = [] }) => Number(writes.get(sql).run(...params).changes),
    query: ({ sql, params = [] }) => db.prepare(sql).all(...params),
    transaction: ({ work }) => transaction(db, work),
    close: () => {
      writes.clear();
      db.close();
    },
  } satisfies SqliteTraceDatabase;
}
