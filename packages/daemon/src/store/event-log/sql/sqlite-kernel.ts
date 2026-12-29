/** Async SQLite execution over the host kernel; event-log policy lives in sqlite-policy. */
// Previously kept the synchronous factory free of an eager peer import; Kysely is declared,
// so this adapter now imports sql statically.
import type { StoredRunSize } from '../retention-types.js';
import { CompiledQuery, sql } from 'kysely';
import type { Clock } from '@jini-ai/core/primitives';
import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { Kysely } from 'kysely';
import type { EventLogAppendInput, EventLogAppendOptions, EventLogEntry, EventLogReplayResult } from '@jini-ai/protocol';
import {
  MEASURE_STORED_RUNS, SQLITE_EVENT_LOG_SCHEMA, resolveTerminalEvents, resolveMaxEntriesPerRun, assertValidReplayCursor,
  existingAppendResult, replayResult, rowToEntry, replayLimit, type SqliteEventLogReplayOptions,
  type SqliteEventLogDatabase, type SqliteEventLogOptions, type SqliteEventLogWithReceipts,
  type SqliteEventLogAppendOptions, type SqliteEventLogAppendResult,
} from './sqlite-policy.js';

type EventDatabase = Kysely<SqliteEventLogDatabase>;

/**
 * Borrow a SQLite kernel, awaiting its readiness and optionally ensuring the owner's schema.
 * Every operation joins the caller's kernel context; append/drop/replay use kernel transactions.
 * Refusals are values: hosts aborting a composed operation must use their exception/rollback path.
 * Close leaves the borrowed kernel open. Driver, readiness and serialization failures propagate.
 * @param required Host kernel with the event-log table subset, plus the host's core Clock.
 * @param optional Schema setup and retention cap; defaults match the synchronous adapter.
 * @returns Concrete log with optional conflict/capacity receipts.
 * @complexity Setup uses a fixed number of statements; replay is O(n) in retained entries.
 * @example
 * const log = await createKernelSqliteEventLog({ kernel, clock }, { schemaSetup: 'host' });
 */
export async function createKernelSqliteEventLog<DB extends SqliteEventLogDatabase>(
  required: { kernel: StorageKernel<Kysely<DB>, DB>; clock: Clock },
  optional: SqliteEventLogOptions = {},
): Promise<SqliteEventLogWithReceipts> {
  const { kernel, clock } = required;
  const maxEntriesPerRun = resolveMaxEntriesPerRun({ value: optional.maxEntriesPerRun });
  if (!kernel || kernel.dialect !== 'sqlite' || kernel.transport !== 'better-sqlite3') {
    throw new Error('createKernelSqliteEventLog: pass a SQLite better-sqlite3 kernel');
  }
  await kernel.ready;
  // Narrow the query type to required tables; keep the same kernel and its async transaction scope.
  const run = <T>(body: (db: EventDatabase) => Promise<T>): Promise<T> =>
    kernel.run(db => body(db as unknown as EventDatabase));
  const terminalEvents = JSON.stringify(resolveTerminalEvents(optional));
  await run(db => setupSchema({ db }, optional));
  const appendWithResult = <P>(input: EventLogAppendInput<P>, options: SqliteEventLogAppendOptions = {}): Promise<SqliteEventLogAppendResult<P>> =>
    kernel.transaction(() => run(db => appendInKernel({ db, input, clock, maxEntriesPerRun }, options)));
  return {
    appendWithResult,
    async append<P>(input: EventLogAppendInput<P>, options: EventLogAppendOptions = {}): Promise<EventLogEntry<P>> {
      // Select only the protocol's dedupe option so the legacy method cannot opt into refusal.
      const result = await appendWithResult(input, options.dedupeKey === undefined ? {} : { dedupeKey: options.dedupeKey }) as { entry: EventLogEntry<P> };
      return result.entry;
    },
    async replay({ runId, afterCursor }: { runId: string; afterCursor: string | null }, options: SqliteEventLogReplayOptions = {}): Promise<EventLogReplayResult> {
      // Validate even when the run is unknown, matching the synchronous adapter.
      assertValidReplayCursor({ afterCursor });
      // One statement for all three reads: another process cannot evict between the gap check
      // and the entry read, which would otherwise return a gap reported as ok. A statement, not a
      // transaction, so replay works on read-only kernels and inside a host's run() body.
      const limit = replayLimit(options);
      return run(db => replayInKernel({ db, runId, afterCursor, limit }));
    },
    async getEvent({ runId, eventId }, { by = 'cursor' } = {}) {
      const lookup = eventLookup({ eventId, by });
      return run(async db => {
        const row = await db.selectFrom('jini_event_log_entries').selectAll()
          .where('run_id', '=', runId).where(lookup.column, '=', lookup.value).executeTakeFirst();
        return row && rowToEntry(row);
      });
    },
    listRunIds(_args: Record<string, never>): Promise<readonly string[]> {
      return run(async db => (await db.selectFrom('jini_event_log_runs').select('run_id')
        .orderBy('run_id').execute()).map(row => row.run_id));
    },
    listRunIdsToRestore({ endedBefore }: { endedBefore: number }): Promise<readonly string[]> {
      return run(db => runIdsToRestore({ db, endedBefore, terminalEvents }));
    },
    async measureStoredRuns() {
      return run(async db => (await db.executeQuery<StoredRunSize>(CompiledQuery.raw(MEASURE_STORED_RUNS, [terminalEvents]))).rows);
    },
    dropFinishedRun({ runId, endedBefore }) {
      return kernel.transaction(() => run(db => dropFinishedInKernel({ db, runId, endedBefore, terminalEvents })));
    },
    drop({ runId }: { runId: string }): Promise<void> {
      return kernel.transaction(() => run(async db => {
        await db.deleteFrom('jini_event_log_entries').where('run_id', '=', runId).execute();
        await db.deleteFrom('jini_event_log_runs').where('run_id', '=', runId).execute();
      }));
    },
    async close(_args: Record<string, never>): Promise<void> { /* Borrowed kernel: the host owns its lifetime. */ },
  };
}

/** Remove the child rows and counter in one transaction, including on host-managed schemas. */
async function dropFinishedInKernel({ db, runId, endedBefore, terminalEvents }: {
  db: EventDatabase; runId: string; endedBefore: number; terminalEvents: string;
}): Promise<boolean> {
  const deleted = await db.deleteFrom('jini_event_log_entries').where('run_id', '=', runId)
    .where(eb => eb.exists(eb.selectFrom('jini_event_log_runs as r')
      .innerJoin('jini_event_log_entries as e', join => join.onRef('e.run_id', '=', 'r.run_id')
        .on('e.cursor', '=', sql<number>`r.next_cursor - 1`))
      .select('e.cursor').where('r.run_id', '=', runId)
      .where('e.event', 'in', terminalEventValues(terminalEvents)).where('e.recorded_at', '<', endedBefore)))
    .executeTakeFirst();
  if (deleted.numDeletedRows === 0n) return false;
  await db.deleteFrom('jini_event_log_runs').where('run_id', '=', runId).execute();
  return true;
}

function terminalEventValues(events: string) {
  return sql<string>`(SELECT value FROM json_each(${events}))`;
}

/** One primary-key lookup per run: its newest entry sits at next_cursor - 1. */
async function runIdsToRestore({ db, endedBefore, terminalEvents }: { db: EventDatabase; endedBefore: number; terminalEvents: string }): Promise<readonly string[]> {
  const rows = await db.selectFrom('jini_event_log_runs as r')
    .leftJoin('jini_event_log_entries as e', join => join.onRef('e.run_id', '=', 'r.run_id')
      .on('e.cursor', '=', sql<number>`r.next_cursor - 1`))
    .select('r.run_id')
    .where(eb => eb.or([
      eb('e.cursor', 'is', null), eb('e.event', 'not in', terminalEventValues(terminalEvents)), eb('e.recorded_at', '>=', endedBefore),
    ]))
    .orderBy('r.run_id').execute();
  return rows.map(row => row.run_id);
}

/** Ensure using the shared DDL, or validate all required columns without issuing DDL/writes. */
async function setupSchema({ db }: { db: EventDatabase }, options: SqliteEventLogOptions = {}): Promise<void> {
  if (options.schemaSetup !== 'host') {
    // Kysely executes one statement at a time; the owner DDL contains no embedded semicolons.
    for (const statement of SQLITE_EVENT_LOG_SCHEMA.split(';').filter(part => part.trim())) {
      await sql.raw(statement).execute(db);
    }
  }
  await db.selectFrom('jini_event_log_runs').select(['run_id', 'next_cursor']).limit(0).execute();
  await db.selectFrom('jini_event_log_entries')
    .select(['run_id', 'cursor', 'event', 'data', 'recorded_at', 'dedupe_key']).limit(0).execute();
}

/**
 * Dedupe precedes the cap; refusals allocate nothing. The caller holds a kernel transaction,
 * which serializes SQLite cursor allocation with projection writes and concurrent appends.
 * @complexity Fixed statement count; count/eviction scan the bounded per-run retained rows.
 */
async function appendInKernel<P>(
  { db, input, clock, maxEntriesPerRun }: {
    db: EventDatabase; input: EventLogAppendInput<P>; clock: Clock; maxEntriesPerRun: number;
  },
  options: SqliteEventLogAppendOptions = {},
): Promise<SqliteEventLogAppendResult<P>> {
  if (options.dedupeKey !== undefined) {
    const row = await db.selectFrom('jini_event_log_entries').selectAll()
      .where('run_id', '=', input.runId).where('dedupe_key', '=', options.dedupeKey).executeTakeFirst();
    if (row) return existingAppendResult({ row, input }, options);
  }
  const { count } = await db.selectFrom('jini_event_log_entries')
    .select(db.fn.countAll<number>().as('count')).where('run_id', '=', input.runId).executeTakeFirstOrThrow();
  if (options.retentionPolicy === 'reject' && count >= maxEntriesPerRun) {
    return { kind: 'capacity-exceeded', maxEntriesPerRun };
  }
  let run = await db.selectFrom('jini_event_log_runs').selectAll()
    .where('run_id', '=', input.runId).executeTakeFirst();
  if (!run) {
    run = { run_id: input.runId, next_cursor: 1 };
    await db.insertInto('jini_event_log_runs').values(run).execute();
  }
  const cursor = run.next_cursor;
  const recordedAt = clock.nowMs();
  await db.insertInto('jini_event_log_entries').values({
    run_id: input.runId, cursor, event: input.event, data: JSON.stringify(input.data ?? null),
    recorded_at: recordedAt, dedupe_key: options.dedupeKey ?? null,
  }).execute();
  await db.updateTable('jini_event_log_runs').set({ next_cursor: cursor + 1 })
    .where('run_id', '=', input.runId).execute();
  if (count + 1 > maxEntriesPerRun) {
    await db.deleteFrom('jini_event_log_entries').where('run_id', '=', input.runId)
      .where('cursor', 'in', db.selectFrom('jini_event_log_entries').select('cursor')
        .where('run_id', '=', input.runId).orderBy('cursor').limit(count + 1 - maxEntriesPerRun)).execute();
  }
  return { kind: 'inserted', entry: { id: String(cursor), event: input.event, data: input.data, recordedAt } };
}

/**
 * Read the run, its oldest retained cursor and the entries after the cursor in ONE statement
 * (SQLite reads a statement from one snapshot), then decide gaps/truncation from that snapshot.
 * A gap loads payloads it then discards; the price of needing no transaction.
 * @complexity One statement; O(n) in retained entries after the cursor.
 */
async function replayInKernel({ db, runId, afterCursor, limit }: {
  db: EventDatabase; runId: string; afterCursor: string | null; limit: number;
}): Promise<EventLogReplayResult> {
  // Cursors start at 1, so "after 0" is every retained entry.
  const after = afterCursor === null ? 0 : Number(afterCursor);
  const rows = await db.selectFrom('jini_event_log_runs as r')
    .leftJoin('jini_event_log_entries as e', join => join.onRef('e.run_id', '=', 'r.run_id').on('e.cursor', '>', after))
    .select(eb => [
      'r.next_cursor', 'e.cursor', 'e.event', 'e.data', 'e.recorded_at',
      eb.selectFrom('jini_event_log_entries').select(eb.fn.min<number>('cursor').as('m'))
        .where('run_id', '=', runId).as('oldest_cursor'),
    ])
    .where('r.run_id', '=', runId).orderBy('e.cursor').limit(limit).execute();
  const [first] = rows;
  if (!first) return { kind: 'unknown-run' };
  const oldest = first.oldest_cursor === null ? undefined : { cursor: first.oldest_cursor };
  const result = replayResult({ run: { run_id: runId, next_cursor: first.next_cursor }, oldest, afterCursor });
  if (result.kind !== 'ok') return result;
  // A row missing any event column carries no entry.
  const entries = rows.flatMap(({ cursor, event, data, recorded_at }) => {
    const missing = cursor === null || event === null;
    return missing || data === null || recorded_at === null ? [] : [rowToEntry({ cursor, event, data, recorded_at })];
  });
  return { ...result, entries };
}

function eventLookup({ eventId, by }: { eventId: string; by: 'cursor' | 'dedupe-key' }) {
  // A host-assigned id may be opaque. Only the generated cursor has numeric validation.
  if (by === 'dedupe-key') return { column: 'dedupe_key' as const, value: eventId };
  assertValidReplayCursor({ afterCursor: eventId });
  return { column: 'cursor' as const, value: Number(eventId) };
}
