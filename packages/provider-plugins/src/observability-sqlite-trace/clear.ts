/**
 * @file Empties the trace file on request and returns the space. It works on the writer's own
 * connection, so it never competes with this process's own writes for a lock.
 */
import { deleteBatches } from './delete-batches.js';
import type { TraceClearRequest, TraceClearResult } from '@jini-ai/core/contracts/observability';
import { serializeTraceAccess, type SqliteTraceDatabase } from './contract.js';
import { removeCrashRows } from './crash-import.js';
import { clearExpired } from './expired-errors.js';
import { SqliteTraceFailure } from './failures.js';
import { clearLaunches, LAUNCH_TABLES } from './launch.js';
import { reclaim } from './retention.js';
import { removeSignalRows } from './signal-tables.js';

/** When a row is from, for a partial clear. A row with no time at all counts as old. */
const ROW_TIMES: Readonly<Record<(typeof LAUNCH_TABLES)[number], string>> = {
  runs: 'coalesce(started_at, ended_at, 0)',
  turns: 'coalesce(started_at, ended_at, 0)',
  tool_calls: 'coalesce(started_at, ended_at, 0)',
  spans: 'started_at',
  errors: 'occurred_at',
  resource_samples: 'ts',
};

async function hasLaunches(db: SqliteTraceDatabase): Promise<boolean> {
  const rows = await db.query({ sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'launches'" });
  return rows.length > 0;
}

async function removeRows(db: SqliteTraceDatabase, before: number | undefined): Promise<number> {
  let removed = 0;
  for (const table of LAUNCH_TABLES) {
    removed += await deleteBatches(db, before === undefined
      ? { table }
      : { table, where: `${ROW_TIMES[table]} < ?`, params: [before] });
  }
  removed += await removeCrashRows(db, before);
  removed += await removeSignalRows(db, before);
  // The dropped-write counter belongs to the history as a whole, so only a full clear resets it.
  if (before === undefined) await deleteBatches(db, { table: 'trace_counters' });
  else await clearExpired(db, { before });
  if (await hasLaunches(db)) await clearLaunches(db, { before, now: Date.now() });
  return removed;
}

/** A file created without incremental reclamation has to be rewritten to shrink. */
async function returnSpace(db: SqliteTraceDatabase): Promise<void> {
  const [mode] = await db.query({ sql: 'PRAGMA auto_vacuum' });
  if (Number(mode?.auto_vacuum) !== 2) await db.exec({ sql: 'VACUUM' });
  await reclaim(db);
}

/**
 * Removes every row, or those from before `before`, in one transaction, then shrinks the file.
 * The rows stay removed when another connection keeps the file from shrinking; that is reported.
 */
export function clearTrace(
  db: SqliteTraceDatabase,
  { before }: TraceClearRequest,
  report: (input: { error: unknown }) => void,
  /** Removes what waits outside the file. It runs first, so no import can bring it back afterwards. */
  removeWaiting: () => void = () => {},
): Promise<TraceClearResult> {
  if (before !== undefined && !Number.isFinite(before)) throw new RangeError('before must be a time in milliseconds.');
  return serializeTraceAccess(db, async () => {
    let removed = 0;
    removeWaiting();
    await db.transaction({ work: async () => { removed = await removeRows(db, before); } });
    try {
      await returnSpace(db);
    } catch (error) {
      report({ error: new SqliteTraceFailure('clear', error) });
    }
    return { removed };
  });
}
