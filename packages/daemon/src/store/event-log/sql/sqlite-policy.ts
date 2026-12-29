/** Shared event-log schema and policies; synchronous and kernel execution retain distinct transactions. */
import type { StoredRunRetentionLog } from '../retention-types.js';
import type { EventLog, EventLogAppendInput, EventLogAppendOptions, EventLogEntry, EventLogReplayResult } from '@jini-ai/protocol';

/**
 * Default per-run retention cap applied when `SqliteEventLogOptions.maxEntriesPerRun` is
 * omitted — see that option's doc for why a durable adapter defaults to a bound instead of
 * mirroring the in-memory reference adapter's unbounded-by-default behavior.
 */
export const DEFAULT_MAX_ENTRIES_PER_RUN = 2000;

/** @internal The event that closes a run; as a run's newest entry it means the run is finished. */
export const RUN_END_EVENT = 'end';

export function resolveTerminalEvents(options: SqliteEventLogOptions): readonly string[] {
  return [...new Set([RUN_END_EVENT, ...(options.terminalEvents ?? [])])];
}

export interface SqliteEventLogOptions {
  /**
   * Maximum entries retained per run before the oldest are evicted. Defaults to
   * {@link DEFAULT_MAX_ENTRIES_PER_RUN} (2000) when omitted — unlike the in-memory reference
   * adapter (`@jini-ai/daemon`'s `createInMemoryEventLog`), where an omitted cap means unbounded,
   * a durable on-disk store defaults to a bounded retention window because unbounded persistent
   * growth is a real, unattended operational risk (disk exhaustion across long-lived runs) in a
   * way an in-process, GC'd, process-lifetime-bounded structure is not. Pass an explicit value
   * (larger, smaller, or `0`) to override the default in either direction — the caller then
   * owns that tradeoff explicitly. Must be a non-negative safe integer; anything else (negative,
   * fractional, `NaN`, `Infinity`) throws at construction time.
   */
  readonly maxEntriesPerRun?: number;
  /** Additional event names that definitively close a run when they are its newest entry.
   * These names also participate in the startup restore cutoff. The engine's `end` always counts.
   */
  readonly terminalEvents?: readonly string[];
  /** Ensure tables by default; host skips DDL and requires an already migrated schema. */
  readonly schemaSetup?: 'ensure' | 'host';
}

/** @internal Validates and resolves `options.maxEntriesPerRun`, applying the documented default. */
export function resolveMaxEntriesPerRun({ value }: { value: number | undefined }, _optional: Record<string, never> = {}): number {
  if (value === undefined) return DEFAULT_MAX_ENTRIES_PER_RUN;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `createSqliteEventLog: options.maxEntriesPerRun must be a non-negative safe integer, got ${value}`,
    );
  }
  return value;
}

/** @internal Validates a `replay(runId, afterCursor)` cursor. `null` ("from the beginning") is always valid. */
export function assertValidReplayCursor({ afterCursor }: { afterCursor: string | null }, _optional: Record<string, never> = {}): void {
  if (afterCursor === null) return;
  const n = Number(afterCursor);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(
      `createSqliteEventLog: invalid replay cursor ${JSON.stringify(afterCursor)} — must be a non-negative safe integer string`,
    );
  }
}

/** Opt in to a positive, SQL-enforced page size; omission reads all retained entries. */
export type SqliteEventLogReplayOptions = { readonly limit?: number };

export function replayLimit({ limit }: SqliteEventLogReplayOptions): number {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new RangeError('SQLite event-log replay limit must be a positive safe integer');
  }
  // SQLite uses -1 for no limit; only the omitted option selects that mode.
  return limit ?? -1;
}

/** A `@jini-ai/daemon` `EventLog` backed by a `better-sqlite3` database, plus a `close()` to release the file handle. */
export interface SqliteEventLog extends EventLog {
  replay(input: { runId: string; afterCursor: string | null }, options?: SqliteEventLogReplayOptions): Promise<EventLogReplayResult>;
  close(_args: Record<string, never>): Promise<void>;
}

export interface RunRow {
  run_id: string;
  // Keep the counter independently of retained entries and persist its bump with the insert.
  // MAX(cursor) + 1 would reuse cursors once eviction removes every retained entry.
  next_cursor: number;
}

export interface EntryRow {
  run_id: string;
  cursor: number;
  event: string;
  // Durable payloads cross a JSON TEXT boundary, unlike the in-memory log's live references.
  // Callers must supply JSON-safe values: object undefined/functions and Map/Set do not round-trip.
  data: string;
  recorded_at: number;
  dedupe_key: string | null;
}

/** Decode the persisted JSON boundary while preserving the original cursor and timestamp. */
export function rowToEntry(row: Pick<EntryRow, 'cursor' | 'event' | 'data' | 'recorded_at'>): EventLogEntry {
  return {
    id: String(row.cursor),
    event: row.event,
    data: JSON.parse(row.data) as unknown,
    recordedAt: row.recorded_at,
  };
}

/** The existing event-log tables; hosts may extend this database with their own tables. */
export interface SqliteEventLogDatabase {
  jini_event_log_runs: RunRow;
  jini_event_log_entries: EntryRow;
}

/** Opt-in append policies; omitted options preserve legacy dedupe and FIFO retention. */
export type SqliteEventLogAppendOptions = EventLogAppendOptions & {
  detectConflicts?: boolean;
  retentionPolicy?: 'evict-oldest' | 'reject';
};

/** Refusals carry no entry because no write or cursor allocation took place. */
export type SqliteEventLogAppendResult<P> =
  | { kind: 'inserted' | 'existing'; entry: EventLogEntry<P> }
  | { kind: 'conflict' }
  | { kind: 'capacity-exceeded'; maxEntriesPerRun: number };

/** Concrete factories expose receipts without widening the protocol's append return type. */
export interface SqliteEventLogWithReceipts extends SqliteEventLog, StoredRunRetentionLog {
  /** Find a retained event by its run-local cursor or by the host's append-time dedupe key. */
  getEvent(input: { runId: string; eventId: string }, options?: { by?: 'cursor' | 'dedupe-key' }): Promise<EventLogEntry | undefined>;

  /**
   * Compare exact persisted JSON only when detectConflicts is true; dedupe precedes capacity.
   * SQL/serialization failures reject. Conflicts/capacity refusals leave all state untouched.
   * @example
   * await log.appendWithResult({ runId: 'r', event: 'update', data: 1 }, { dedupeKey: 'k', detectConflicts: true });
   */
  appendWithResult<P>(
    required: EventLogAppendInput<P>,
    optional?: SqliteEventLogAppendOptions,
  ): Promise<SqliteEventLogAppendResult<P>>;
}

/** Resolve an existing row without writes; legacy retries do not serialize the new payload. */
export function existingAppendResult<P>(
  { row, input }: { row: EntryRow; input: EventLogAppendInput<P> },
  options: SqliteEventLogAppendOptions = {},
): SqliteEventLogAppendResult<P> {
  if (options.detectConflicts && (row.event !== input.event || row.data !== JSON.stringify(input.data ?? null))) {
    return { kind: 'conflict' };
  }
  return { kind: 'existing', entry: rowToEntry(row) as EventLogEntry<P> };
}

/** Decide replay status before loading payloads, keeping a replay gap to indexed lookups only. */
export function replayResult({ run, oldest, afterCursor }: {
  run: RunRow;
  oldest: Pick<EntryRow, 'cursor'> | undefined;
  afterCursor: string | null;
}): EventLogReplayResult {
  if (afterCursor === null) {
    const truncated = oldest !== undefined && oldest.cursor > 1;
    return { kind: 'ok', entries: [], ...(truncated ? { truncated: true as const } : {}) };
  }
  const oldestRetainedId = oldest ? oldest.cursor : run.next_cursor;
  if (Number(afterCursor) < oldestRetainedId - 1) {
    return { kind: 'replay-gap', requestedCursor: afterCursor, oldestAvailableCursor: oldest ? String(oldest.cursor) : null };
  }
  return { kind: 'ok', entries: [] };
}

/** Owner's DDL for both automatic setup and host-managed migrations; no schema fork. */
export const SQLITE_EVENT_LOG_SCHEMA: string = `
    CREATE TABLE IF NOT EXISTS jini_event_log_runs (
      run_id TEXT PRIMARY KEY,
      next_cursor INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jini_event_log_entries (
      run_id TEXT NOT NULL,
      cursor INTEGER NOT NULL,
      event TEXT NOT NULL,
      data TEXT NOT NULL,
      recorded_at INTEGER NOT NULL,
      dedupe_key TEXT,
      PRIMARY KEY (run_id, cursor)
    );

    CREATE INDEX IF NOT EXISTS idx_jini_event_log_entries_dedupe
      ON jini_event_log_entries (run_id, dedupe_key)
      WHERE dedupe_key IS NOT NULL;
`;

/** Account for row values in bytes, without counting SQLite pages, indexes or freelist space. */
export const MEASURE_STORED_RUNS = `
  SELECT r.run_id AS runId,
         CASE WHEN newest.event IN (SELECT value FROM json_each(?)) THEN newest.recorded_at END AS endedAt,
         length(CAST(r.run_id AS BLOB)) + 8 AS runBytes,
         coalesce(sum(length(CAST(e.run_id AS BLOB)) + 16 +
           length(CAST(e.event AS BLOB)) + length(CAST(e.data AS BLOB)) +
           coalesce(length(CAST(e.dedupe_key AS BLOB)), 0)), 0) AS entryBytes
  FROM jini_event_log_runs r
  LEFT JOIN jini_event_log_entries newest ON newest.run_id = r.run_id AND newest.cursor = r.next_cursor - 1
  LEFT JOIN jini_event_log_entries e ON e.run_id = r.run_id
  GROUP BY r.run_id
`;

// The first write in the transaction rechecks the newest row so a resumed run survives.
export const DELETE_FINISHED_RUN_ENTRIES = `
  DELETE FROM jini_event_log_entries WHERE run_id = ? AND EXISTS (
    SELECT 1 FROM jini_event_log_runs r
    JOIN jini_event_log_entries e ON e.run_id = r.run_id AND e.cursor = r.next_cursor - 1
    WHERE r.run_id = ? AND e.event IN (SELECT value FROM json_each(?)) AND e.recorded_at < ?
  )
`;
