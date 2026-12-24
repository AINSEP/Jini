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

const TIME_INDEX = 'trace_expired_by_time';

/** Prepare the index outside the deletion transaction. Small histories never need it. */
export async function prepareExpiredTrim(db: SqliteTraceDatabase, limit: number): Promise<boolean> {
  const indexed = await db.query({ sql: `SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = '${TIME_INDEX}'` });
  if (indexed.length > 0) return true;
  // A batch can remove a set of child errors as well as its directly selected error rows.
  const near = await db.query({ sql: `SELECT 1 FROM trace_counters WHERE ${EXPIRED_MARKS}
    LIMIT 1 OFFSET ${REMEMBERED - 2 * limit - 1}` });
  if (near.length === 0) return false;
  const sql = `CREATE INDEX IF NOT EXISTS ${TIME_INDEX}
    ON trace_counters (value DESC, name DESC) WHERE ${EXPIRED_MARKS}`;
  await (db.buildIndex?.({ sql }) ?? db.exec({ sql }));
  return true;
}

export async function trimExpired(db: SqliteTraceDatabase, limit: number, indexed: boolean): Promise<boolean> {
  if (!indexed) {
    // A second writer can fill the remaining space since the preparation check. In that case
    // schedule another batch with the index, instead of sorting all its markers here.
    const excess = await db.query({ sql: `SELECT 1 FROM trace_counters WHERE ${EXPIRED_MARKS} LIMIT 1 OFFSET ${REMEMBERED}` });
    return excess.length > 0;
  }
  const removed = await db.run({
    sql: `DELETE FROM trace_counters WHERE name IN
      (SELECT name FROM trace_counters INDEXED BY ${TIME_INDEX} WHERE ${EXPIRED_MARKS}
        ORDER BY value DESC, name DESC LIMIT ? OFFSET ${REMEMBERED})`,
    params: [limit],
  });
  return removed === limit;
}

export function wasExpired(query: Query, errorId: string): boolean {
  return query('SELECT 1 FROM trace_counters WHERE name = ?', [`expired:${errorId}`]).length > 0;
}
