import type { DatabaseSync } from 'node:sqlite';
import { validateTraceSchemaVersion } from './schema.js';

type TraceConnection = Pick<DatabaseSync, 'exec' | 'close'> & {
  prepare(sql: string): { get(): { user_version?: unknown } | undefined };
};

export function checkTraceSchema(db: Pick<TraceConnection, 'prepare'>): void {
  validateTraceSchemaVersion(db.prepare('PRAGMA user_version').get()?.user_version);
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
