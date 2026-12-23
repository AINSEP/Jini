import { setImmediate } from 'node:timers/promises';
import { serializeTraceAccess, type SqliteTraceDatabase } from './contract.js';
import type { Statement } from './statements.js';
import { refusesOneRecord, SqliteTraceFailure } from './failures.js';

const CAPACITY = 2_048;
const INCIDENT_RESERVE = 128;
const BATCH_SIZE = 128;
/** A transaction takes no more records once it has run this long. The driver is synchronous, so the
 * app's requests wait on its thread until the commit. */
const SLICE_MS = 2;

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

/** Commits as many of the records as fit one slice, at least one, and returns how many. */
async function commitBatch(db: SqliteTraceDatabase, batch: readonly CreateStatements[], dropped: number): Promise<number> {
  let written = 0;
  await serializeTraceAccess(db, () => db.transaction({ work: async () => {
    const startedAt = performance.now();
    written = 0;
    for (const create of batch) {
      for (const statement of create()) await db.run(statement);
      written += 1;
      if (performance.now() - startedAt >= SLICE_MS) break;
    }
    // Persist overload losses with the same commit as the rows they accompany.
    if (dropped !== 0) await db.run({
      sql: `INSERT INTO trace_counters (name, value) VALUES ('dropped', ?)
        ON CONFLICT(name) DO UPDATE SET value = value + excluded.value`,
      params: [dropped],
    });
  } }));
  return written;
}

/** One record of a batch was refused. The others must not be lost with it, so each gets its own
 * transaction; returns how many were refused and why the first one was. */
async function commitEach(options: WriterOptions, { opened, batch }: { opened: SqliteTraceDatabase; batch: readonly CreateStatements[] }) {
  let refused = 0;
  let cause: unknown;
  for (const create of batch) {
    await setImmediate();
    await options.serialize(() => commitBatch(opened, [create], 0)).catch(error => {
      refused += 1;
      cause ??= error;
    });
  }
  return { refused, cause };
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

/** Counts what a failed write lost. Retrying automatically could spin on a broken disk, so only a
 * refused record is retried: that is about the record, not the file. */
async function lostRecords(options: WriterOptions, { opened, batch, cause }: {
  opened: SqliteTraceDatabase | undefined; batch: readonly CreateStatements[]; cause: unknown;
}): Promise<number> {
  if (opened && refusesOneRecord(cause)) {
    const result = await commitEach(options, { opened, batch });
    if (result.refused !== 0) options.report({ error: new SqliteTraceFailure('record', result.cause, true) });
    return result.refused;
  }
  // Connection setup has already classified the failing phase and removed driver details.
  options.report({ error: cause instanceof SqliteTraceFailure ? cause : new SqliteTraceFailure('batch', cause, true) });
  // Count the entire rolled-back batch.
  return batch.length;
}

/** The one connection. A queued batch and `use` can both be first; they must share it. */
function sharedConnection(connect: WriterOptions['connect']) {
  let db: SqliteTraceDatabase | undefined;
  let opening: Promise<SqliteTraceDatabase> | undefined;
  let reached = false;
  return {
    current: () => db,
    /** Stays true after a close, for a reader that asks whether the file was ever opened. */
    opened: () => reached,
    release: () => { db = undefined; },
    open(): Promise<SqliteTraceDatabase> {
      if (db) return Promise.resolve(db);
      opening ??= connect().then(opened => { reached = true; return db = opened; }).finally(() => { opening = undefined; });
      return opening;
    },
  };
}

export function createWriteQueue(options: WriterOptions) {
  const pending: CreateStatements[] = [];
  const barrier = createFlushBarrier();
  const link = sharedConnection(options.connect);
  let using: Promise<unknown> = Promise.resolve();
  let active: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let inFlight = 0;
  let dropped = 0;
  let persisted = 0;

  async function writeBatch() {
    const batch = pending.splice(0, barrier.batchSize());
    inFlight = batch.length;
    const reportedDrops = dropped;
    let committed = false;
    try {
      const opened = link.current() ?? await link.open();
      const written = await options.serialize(() => commitBatch(opened, batch, reportedDrops - persisted));
      persisted = reportedDrops;
      committed = true;
      // What did not fit the slice goes back to the front, still in order.
      pending.unshift(...batch.splice(written));
      await options.afterCommit(opened);
    } catch (cause) {
      // Records that were committed must never be written again.
      const lost = await lostRecords(options, { opened: committed ? undefined : link.current(), batch, cause });
      // Added after the wait: records refused at the door meanwhile are counted in `dropped` too.
      dropped += lost;
    } finally {
      inFlight = 0;
      barrier.complete(batch.length);
    }
  }

  async function drain() {
    while (pending.length !== 0) {
      // Yield between slices even with a synchronous host driver.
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
    const result = barrier.flush().then(link.open).then(opened => options.serialize(() => work(opened)));
    // Close waits for it, so the connection is never closed under it.
    using = Promise.allSettled([using, result]);
    return result;
  }

  return {
    use,
    write: (create: () => Statement, incident = false) => enqueue(() => [create()], incident),
    writeGroup: enqueue,
    droppedWrites: () => dropped,
    opened: link.opened,
    flush: barrier.flush,
    close: () => closing ??= Promise.resolve(active).then(() => using).then(async () => {
      const db = link.current();
      if (db) {
        await saveLosses(options, { opened: db, count: dropped - persisted });
        await options.close(db);
      }
      link.release();
      options.shutdown();
    }),
  };
}
