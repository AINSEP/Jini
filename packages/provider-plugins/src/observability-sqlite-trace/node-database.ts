import type { DatabaseSync } from 'node:sqlite';

/** Turn on WAL before returning an open database to the trace provider. */
export function enableTraceWal(db: Pick<DatabaseSync, 'exec' | 'close'>): void {
  try {
    db.exec('PRAGMA journal_mode = WAL');
  } catch (error) {
    // Cleanup can also fail. Keep the original storage diagnosis first.
    try { db.close(); }
    catch { /* Preserve the WAL setup error even when closing fails. */ }
    throw error;
  }
}
