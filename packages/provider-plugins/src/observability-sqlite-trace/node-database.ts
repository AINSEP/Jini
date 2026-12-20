import type { DatabaseSync } from 'node:sqlite';

/** Turn on WAL before returning an open database to the trace provider. */
export function enableTraceWal(db: Pick<DatabaseSync, 'exec' | 'close'>): void {
  try {
    db.exec('PRAGMA journal_mode = WAL');
  } catch (error) {
    // Cleanup can also fail. Keep the original storage diagnosis first.
    try { db.close(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Could not enable SQLite trace WAL.', { cause: error }); }
    throw error;
  }
}
