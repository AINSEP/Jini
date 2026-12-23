import { setImmediate } from 'node:timers/promises';
import { serializeTraceAccess, type SqliteTraceDatabase } from './contract.js';
import type { Statement } from './statements.js';
import { SqliteTraceFailure } from './failures.js';

const CAPACITY = 2_048;
const INCIDENT_RESERVE = 128;
const BATCH_SIZE = 128;

type CreateStatements = () => readonly Statement[];
type FailureReporter = (input: { readonly error: unknown }) => void;

interface WriterOptions {
  connect(): Promise<SqliteTraceDatabase>;
  serialize<T>(work: () => Promise<T>): Promise<T>;
  afterCommit(db: SqliteTraceDatabase): Promise<void> | undefined;
  close(db: SqliteTraceDatabase): Promise<void>;
  report: FailureReporter;
  shutdown(): void;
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

export function createFlushWaiter() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function createFlushBarrier() {
  let admitted = 0;
  let completed = 0;
  const waiters = new Map<number, { promise: Promise<void>; resolve: () => void }>();
  return {
    admit() { admitted += 1; },
    batchSize() {
      // Keep later arrivals out of an explicit flush's transaction.
      const next = waiters.keys().next().value ?? Infinity;
      return Math.min(BATCH_SIZE, next - completed);
    },
    complete(count: number) {
      completed += count;
      for (const [target, waiter] of waiters) {
        // Targets are inserted in admission order; later callers can share the same target.
        if (target > completed) break;
        waiters.delete(target);
        waiter.resolve();
      }
    },
    flush() {
      if (completed === admitted) return Promise.resolve();
      const waiter = waiters.get(admitted) ?? createFlushWaiter();
      waiters.set(admitted, waiter);
      return waiter.promise;
    },
  };
}

/** Losses since the last commit have no batch to travel with. */
async function saveLosses(options: WriterOptions, { opened, count }: { opened: SqliteTraceDatabase; count: number }) {
  if (count === 0) return;
  // Closing goes on if this fails: whatever stopped the write has been reported already.
  await options.serialize(() => commitBatch(opened, [], count)).catch(() => {});
}

export function createWriteQueue(options: WriterOptions) {
  const pending: CreateStatements[] = [];
  const barrier = createFlushBarrier();
  let db: SqliteTraceDatabase | undefined;
  let opening: Promise<SqliteTraceDatabase> | undefined;
  let using: Promise<unknown> = Promise.resolve();
  let active: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let inFlight = 0;
  let dropped = 0;
  let persisted = 0;

  /** A queued batch and `use` can both be first; they must share one connection. */
  function connection(): Promise<SqliteTraceDatabase> {
    if (db) return Promise.resolve(db);
    opening ??= options.connect().then(opened => db = opened).finally(() => { opening = undefined; });
    return opening;
  }

  async function writeBatch() {
    const batch = pending.splice(0, barrier.batchSize());
    inFlight = batch.length;
    const reportedDrops = dropped;
    try {
      const opened = db ?? await connection();
      await options.serialize(() => commitBatch(opened, batch, reportedDrops - persisted));
      persisted = reportedDrops;
      await options.afterCommit(opened);
    } catch (cause) {
      // Count the entire rolled-back batch. Retrying automatically could spin on a broken disk.
      dropped += batch.length;
      // Connection setup has already classified the failing phase and removed driver details.
      options.report({ error: cause instanceof SqliteTraceFailure ? cause : new SqliteTraceFailure('batch', cause, true) });
    } finally {
      inFlight = 0;
      barrier.complete(batch.length);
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

  function enqueue(create: CreateStatements, incident = false): boolean {
    // A record offered after shutdown started is as lost as one refused under load.
    if (closing) {
      dropped += 1;
      return false;
    }
    const limit = incident ? CAPACITY : CAPACITY - INCIDENT_RESERVE;
    // Include in-flight writes so opening a slow database cannot bypass backpressure.
    if (pending.length + inFlight >= limit) {
      dropped += 1;
      return false;
    }
    pending.push(create);
    barrier.admit();
    active ??= drain();
    return true;
  }

  /** Runs `work` on the writer's own connection, after everything already queued and between batches. */
  function use<T>(work: (db: SqliteTraceDatabase) => Promise<T>): Promise<T> {
    if (closing) return Promise.reject(new Error('The trace is closed.'));
    const result = barrier.flush().then(connection).then(opened => options.serialize(() => work(opened)));
    // Close waits for it, so the connection is never closed under it.
    using = Promise.allSettled([using, result]);
    return result;
  }

  return {
    use,
    write: (create: () => Statement, incident = false) => enqueue(() => [create()], incident),
    writeGroup: enqueue,
    droppedWrites: () => dropped,
    flush: barrier.flush,
    close: () => closing ??= Promise.resolve(active).then(() => using).then(async () => {
      if (db) {
        await saveLosses(options, { opened: db, count: dropped - persisted });
        await options.close(db);
      }
      db = undefined;
      options.shutdown();
    }),
  };
}
