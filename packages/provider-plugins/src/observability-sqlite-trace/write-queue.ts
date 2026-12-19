import { setImmediate } from 'node:timers/promises';
import { serializeTraceAccess, type SqliteTraceDatabase } from './contract.js';
import type { Statement } from './statements.js';

const CAPACITY = 2_048;
const INCIDENT_RESERVE = 128;
const BATCH_SIZE = 128;

type CreateStatements = () => readonly Statement[];
type FailureReporter = (input: { readonly error: unknown }) => void;

export class SqliteTraceBatchError extends Error {
  readonly code = 'sqlite_trace_batch_failed' as const;

  constructor(cause: unknown) {
    super('The SQLite trace writer could not commit a batch. The batch was dropped.', { cause });
  }
}

interface WriterOptions {
  connect(): Promise<SqliteTraceDatabase>;
  serialize<T>(work: () => Promise<T>): Promise<T>;
  afterCommit(db: SqliteTraceDatabase): Promise<void> | undefined;
  close(db: SqliteTraceDatabase): Promise<void>;
  report: FailureReporter;
}

async function commitBatch(db: SqliteTraceDatabase, batch: readonly CreateStatements[], dropped: number) {
  await serializeTraceAccess(db, () => db.transaction({ work: async () => {
    for (const create of batch) {
      for (const statement of create()) await db.run(statement);
    }
    // Persist overload losses with the same commit as the rows they accompany.
    if (dropped !== 0) await db.run({
      sql: `INSERT INTO trace_counters (name, value) VALUES ('dropped', ?)
        ON CONFLICT(name) DO UPDATE SET value = value + excluded.value`,
      params: [dropped],
    });
  } }));
}

export function createWriteQueue(options: WriterOptions) {
  const pending: CreateStatements[] = [];
  let db: SqliteTraceDatabase | undefined;
  let active: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let inFlight = 0;
  let dropped = 0;
  let persisted = 0;

  async function writeBatch() {
    const batch = pending.splice(0, BATCH_SIZE);
    inFlight = batch.length;
    const reportedDrops = dropped;
    try {
      const connection = db ??= await options.connect();
      await options.serialize(() => commitBatch(connection, batch, reportedDrops - persisted));
      persisted = reportedDrops;
      await options.afterCommit(connection);
    } catch (cause) {
      // Count the entire rolled-back batch. Retrying automatically could spin on a broken disk.
      dropped += batch.length;
      options.report({ error: new SqliteTraceBatchError(cause) });
    } finally {
      inFlight = 0;
    }
  }

  async function drain() {
    while (pending.length !== 0) {
      // Yield between batches even with a synchronous host driver.
      await setImmediate();
      await writeBatch();
    }
    active = undefined;
  }

  function enqueue(create: CreateStatements, incident = false) {
    if (closing) return;
    const limit = incident ? CAPACITY : CAPACITY - INCIDENT_RESERVE;
    // Include in-flight writes so opening a slow database cannot bypass backpressure.
    if (pending.length + inFlight >= limit) {
      dropped += 1;
      return;
    }
    pending.push(create);
    active ??= drain();
  }

  return {
    write: (create: () => Statement, incident = false) => enqueue(() => [create()], incident),
    writeGroup: enqueue,
    droppedWrites: () => dropped,
    flush: () => active ?? Promise.resolve(),
    close: () => closing ??= Promise.resolve(active).then(async () => {
      if (db) await options.close(db);
      db = undefined;
    }),
  };
}
