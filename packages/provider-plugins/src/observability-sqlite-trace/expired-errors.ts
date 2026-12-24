import { deleteBatches } from './delete-batches.js';
/**
 * @file Which errors the age or size limit removed, so that a lookup by id can say so instead of
 * guessing. Each is one row of `trace_counters`, named after the error and holding when it happened:
 * no new table, and a build that does not know the rows is not affected by them.
 */
import type { SqliteTraceDatabase, SqlValue } from './contract.js';
import type { Query } from './timings.js';

/** The newest removed errors are remembered; an older one can no longer be told apart. */
const REMEMBERED = 10_000;
// ';' follows ':', so the range holds every name with the prefix and nothing else.
const MARKS = "name >= 'expired:' AND name < 'expired;'";

/** Call before the rows are deleted, inside the same transaction. */
export async function noteExpired(db: SqliteTraceDatabase, { where, params }: { where: string; params: readonly SqlValue[] }): Promise<void> {
  await db.run({
    sql: `INSERT OR REPLACE INTO trace_counters (name, value) SELECT 'expired:' || error_id, occurred_at FROM errors WHERE ${where}`,
    params: [...params],
  });
}

export async function trimExpired(db: SqliteTraceDatabase): Promise<void> {
  await db.run({
    sql: `DELETE FROM trace_counters WHERE name IN
      (SELECT name FROM trace_counters WHERE ${MARKS} ORDER BY value DESC LIMIT -1 OFFSET ${REMEMBERED})`,
  });
}

/** A partial clear removes the history before a time, and these marks are part of it. */
export async function clearExpired(db: SqliteTraceDatabase, { before, keepGoing }: { before: number; keepGoing?: () => boolean }): Promise<void> {
  await deleteBatches(db, { table: 'trace_counters', where: `${MARKS} AND value < ?`, params: [before] }, keepGoing, true);
}

export function wasExpired(query: Query, errorId: string): boolean {
  return query('SELECT 1 FROM trace_counters WHERE name = ?', [`expired:${errorId}`]).length > 0;
}
