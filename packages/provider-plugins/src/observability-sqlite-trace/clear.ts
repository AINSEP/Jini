/**
 * @file Empties the trace file on request and makes deleted pages available for reuse. It works on the writer's own
 * connection, so it never competes with this process's own writes for a lock.
 */
import { setImmediate } from 'node:timers/promises';
import type { TraceClearRequest, TraceClearResult } from '@jini-ai/core/contracts/observability';
import { serializeTraceAccess, type SqliteTraceDatabase, type SqlValue } from './contract.js';
import { advanceClearGeneration, installClearGeneration } from './clear-generation.js';
import { EXPIRED_MARKS } from './expired-errors.js';
import { SqliteTraceFailure } from './failures.js';
import { currentLaunchId, RUNNING_WITHIN_MS } from './launch.js';
import { reclaim } from './retention.js';
import { noLinkedRows } from './stored-evidence.js';
import { WITHHELD, WITHHELD_AGE } from './withheld-schema.js';
import { SIGNAL_TIMES, tableNames } from './signal-tables.js';

import { extraTraceTables } from './trace-table-catalog.js';

const SLICE_ROWS = 100;

/** When a row is from, for a partial clear. A row with no time at all counts as old. */
const ROW_TIMES: Readonly<Record<string, string>> = {
  // Before the errors: a clear that is cut short must not leave facts without the error that links them to a trace.
  error_facts: SIGNAL_TIMES.error_facts!,
  runs: 'coalesce(started_at, ended_at, 0)',
  turns: 'coalesce(started_at, ended_at, 0)',
  tool_calls: 'coalesce(started_at, ended_at, 0)',
  spans: 'started_at',
  errors: 'occurred_at',
  resource_samples: 'ts',
  crashes: 'occurred_at',
  release_baselines: 'saved_at',
  ...SIGNAL_TIMES,
};

interface Target {
  readonly table: string;
  readonly where: string;
  readonly params: readonly SqlValue[];
  readonly counted: boolean;
}

interface Fence extends Target { readonly last: SqlValue; readonly generation: number | bigint }

/** Removes finished launches, keeping this process's own and any other that is still running. */
function launchTarget(before: number | undefined): Target {
  const older = before === undefined ? '' : ' AND coalesce(stopped_at, last_seen_at) < ?';
  return { table: 'launches', counted: false,
    where: `launch_id <> ? AND (stopped_at IS NOT NULL OR last_seen_at < ?)${older}`,
    params: [currentLaunchId(), Date.now() - RUNNING_WITHIN_MS, ...(before === undefined ? [] : [before])] };
}

function targets(before: number | undefined, extra: readonly (readonly [string, string])[]): Target[] {
  const data = [...Object.entries(ROW_TIMES), ...extra].map(([table, time]) => ({
    table, where: before === undefined ? '1' : `${time} < ?`, params: before === undefined ? [] : [before], counted: true,
  }));
  // The dropped-write counter belongs to the history as a whole, so only a full clear resets it.
  const counters = { table: 'trace_counters', counted: false,
    where: before === undefined ? `name <> '${WITHHELD_AGE}'` : `${EXPIRED_MARKS} AND value < ?`, params: before === undefined ? [] : [before] };
  return [...data, counters, launchTarget(before)];
}

async function snapshot(db: SqliteTraceDatabase, before: number | undefined): Promise<Fence[]> {
  const found: Fence[] = [];
  await db.transaction({ work: async () => {
    const generation = await advanceClearGeneration(db);
    const present = await tableNames(db);
    // The fence includes writes from other processes that committed while this store drained its queue.
    const withheld = { table: WITHHELD, where: '1', params: [], counted: false };
    const extra = (await extraTraceTables(db, present)).map(({ table, time }) => [table, `"${time}"`] as const);
    for (const target of [...targets(before, extra), withheld]) {
      if (!present.has(target.table)) continue;
      await installClearGeneration(db, target.table);
      const [row] = await db.query({ sql: `SELECT max(rowid) AS last FROM ${target.table}` });
      if (typeof row?.last === 'number' || typeof row?.last === 'bigint') found.push({ ...target, last: row.last, generation });
    }
  } });
  return found;
}

async function removeSlice(db: SqliteTraceDatabase, target: Fence, after: SqlValue | undefined) {
  // Scan a fixed number of rowids before checking the time predicate. Even a sparse partial clear
  // then releases its write lock without scanning the entire retained table.
  const older = after === undefined ? '' : ' AND rowid > ?';
  const params = after === undefined ? [target.last] : [target.last, after];
  const rows = await db.query({ sql: `SELECT rowid AS rowid FROM ${target.table} WHERE rowid <= ?${older} ORDER BY rowid LIMIT ?`,
    params: [...params, SLICE_ROWS] });
  const ids = rows.map(row => row.rowid as number | bigint);
  if (ids.length === 0) return { removed: 0, next: undefined };
  const where = target.table === WITHHELD ? await noLinkedRows(db, WITHHELD) : target.where;
  const removed = await db.run({
    sql: `DELETE FROM ${target.table} WHERE rowid IN (${ids.map(() => '?').join(',')}) AND clear_generation < ? AND (${where})`,
    params: [...ids, target.generation, ...target.params],
  });
  return { removed, next: ids.length === SLICE_ROWS ? ids.at(-1) : undefined };
}

async function removeRows(db: SqliteTraceDatabase, before: number | undefined, keepGoing: () => boolean): Promise<number> {
  let removed = 0;
  // Bound each table at the start so appends by another writer survive later slices of this clear.
  for (const target of await snapshot(db, before)) {
    let after: SqlValue | undefined;
    while (keepGoing()) {
      const result = await db.transaction({ work: () => removeSlice(db, target, after) });
      if (target.counted) removed += result.removed;
      if (result.next === undefined) break;
      after = result.next;
      await setImmediate();
    }
  }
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
