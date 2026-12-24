/**
 * @file Empties the trace file on request and makes deleted pages available for reuse. It works on the writer's own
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

async function removeRows(db: SqliteTraceDatabase, before: number | undefined, keepGoing: () => boolean): Promise<number> {
  let removed = 0;
  for (const table of LAUNCH_TABLES) {
    removed += await deleteBatches(db, before === undefined
      ? { table }
      : { table, where: `${ROW_TIMES[table]} < ?`, params: [before] }, keepGoing, true);
  }
  removed += await removeCrashRows(db, before, keepGoing, true);
  removed += await removeSignalRows(db, before, keepGoing);
  // The dropped-write counter belongs to the history as a whole, so only a full clear resets it.
  if (before === undefined) await deleteBatches(db, { table: 'trace_counters' }, keepGoing, true);
  else await clearExpired(db, { before, keepGoing });
  if (await hasLaunches(db)) await clearLaunches(db, { before, now: Date.now(), keepGoing });
  return removed;
}

class TraceClearInterrupted extends Error {
  readonly code = 'sqlite_trace_clear_interrupted';

  constructor() { super('Clearing recorded data stopped because the store is closing. Some rows may already have been cleared.'); }
}

/** Clears bounded transactions and reclaims incremental pages. Existing files can reuse freed pages. */
export function clearTrace(
  db: SqliteTraceDatabase,
  { before }: TraceClearRequest,
  report: (input: { error: unknown }) => void,
  /** Removes what waits outside the file. It runs first, so no import can bring it back afterwards. */
  removeWaiting: () => void = () => {},
  keepGoing: () => boolean = () => true,
): Promise<TraceClearResult> {
  if (before !== undefined && !Number.isFinite(before)) throw new RangeError('before must be a time in milliseconds.');
  return serializeTraceAccess(db, async () => {
    if (!keepGoing()) throw new TraceClearInterrupted();
    removeWaiting();
    const removed = await removeRows(db, before, keepGoing);
    if (!keepGoing()) throw new TraceClearInterrupted();
    try {
      await reclaim(db);
    } catch (error) {
      report({ error: new SqliteTraceFailure('clear', error) });
    }
    return { removed };
  });
}
