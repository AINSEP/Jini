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
export const EXPIRED_MARKS = "name >= 'expired:' AND name < 'expired;'";

/** Call before the rows are deleted, inside the same transaction. */
export async function noteExpired(db: SqliteTraceDatabase, { where, params }: { where: string; params: readonly SqlValue[] }): Promise<void> {
  await db.run({
    sql: `INSERT OR REPLACE INTO trace_counters (name, value) SELECT 'expired:' || error_id, occurred_at FROM errors WHERE ${where}`,
    params: [...params],
  });
}

function ensureExpiredIndex(db: SqliteTraceDatabase): Promise<void> | void {
  // Keep the bounded retention walk on an index even if other counters occupy this table.
  return db.exec({ sql: `CREATE INDEX IF NOT EXISTS trace_expired_by_time
    ON trace_counters (value DESC, name DESC) WHERE ${EXPIRED_MARKS}` });
}

export async function trimExpired(db: SqliteTraceDatabase, limit: number): Promise<number> {
  // Use the name index for a bounded existence check. Small histories need no second index.
  const excess = await db.query({ sql: `SELECT 1 FROM trace_counters WHERE ${EXPIRED_MARKS} LIMIT 1 OFFSET ${REMEMBERED}` });
  if (excess.length === 0) return 0;
  await ensureExpiredIndex(db);
  return db.run({
    sql: `DELETE FROM trace_counters WHERE name IN
      (SELECT name FROM trace_counters WHERE ${EXPIRED_MARKS} ORDER BY value DESC, name DESC
        LIMIT ? OFFSET ${REMEMBERED})`,
    params: [limit],
  });
}

export function wasExpired(query: Query, errorId: string): boolean {
  return query('SELECT 1 FROM trace_counters WHERE name = ?', [`expired:${errorId}`]).length > 0;
}
