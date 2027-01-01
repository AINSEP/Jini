import { setImmediate } from 'node:timers/promises';
import { serializeTraceAccess, type SqliteTraceDatabase } from './contract.js';
import type { Statement } from './statements.js';
import type { TraceOwners } from './withheld-evidence.js';
import { refusesOneRecord, SqliteTraceFailure } from './failures.js';

const CAPACITY = 2_048;
const INCIDENT_RESERVE = 128;
const BATCH_SIZE = 128;
/** A short queue keeps a transaction to this long: the driver is synchronous, so the app's requests
 * wait on its thread until the commit. */
const SLICE_MS = 2;
/** From this many waiting records a transaction takes a whole batch. Short slices fall behind a busy
 * app, then the queue fills and records are refused. */
const LONG_QUEUE = CAPACITY / 4;
/** The writer checkpoints once it has saved this many records and the queue has then stayed empty this
 * long. A checkpoint runs on the app's thread too, so it waits for a pause, not a gap between requests. */
const CHECKPOINT_AFTER = BATCH_SIZE;
const QUIET_MS = 100;

type CreateStatements = () => readonly Statement[];
export type QueuedWrite = ((db: SqliteTraceDatabase, owners: TraceOwners) => Promise<(() => void) | void>) & {
  readonly isolated?: true;
  readonly occurrence?: { key: string; id: string; first: number; last: number; count: number };

};

// Keep individual receipts through a burst. Beyond one batch, only combine pending
// occurrences, never a row already handed to SQLite or a privacy rewrite.
function coalesce(pending: readonly QueuedWrite[], next: QueuedWrite, threshold = BATCH_SIZE): boolean {
  const incoming = next.occurrence;
  if (!incoming || pending.length < threshold) return false;
  let matches = 0;
  for (const write of pending) {
    const group = write.occurrence;
    if (!group || group.key !== incoming.key || group.id === incoming.id) continue;
    if (++matches < threshold) continue;
    group.first = Math.min(group.first, incoming.first);
    group.last = Math.max(group.last, incoming.last);
    group.count++;
    return true;
  }
  return false;
}

// At capacity a new kind can take a repeat's slot, preserving both the first
// receipt and the number of writes that an earlier flush is waiting for.
function replaceRepeat(pending: QueuedWrite[], incoming: QueuedWrite): boolean {
  if (!incoming.occurrence || pending.some(item => item.occurrence?.key === incoming.occurrence?.key)) return false;
  const first = new Map<string, NonNullable<QueuedWrite['occurrence']>>();
  for (const [index, write] of pending.entries()) {
    const repeat = write.occurrence;
    if (!repeat) continue;
    const group = first.get(repeat.key);
    if (!group) first.set(repeat.key, repeat);
    else if (group.id !== repeat.id) {
      group.count += repeat.count;
      group.first = Math.min(group.first, repeat.first);
      group.last = Math.max(group.last, repeat.last);
      pending[index] = incoming;
      return true;
    }
  }
  return false;
}

function statements(create: CreateStatements): QueuedWrite {
  return async db => { for (const statement of create()) await db.run(statement); };
}

type FailureReporter = (input: { readonly error: unknown }) => void;

interface WriterOptions {
  connect(): Promise<SqliteTraceDatabase>;
  serialize<T>(work: () => Promise<T>): Promise<T>;
  afterCommit(db: SqliteTraceDatabase): Promise<void> | undefined;
  close(db: SqliteTraceDatabase): Promise<void>;
  report: FailureReporter;
  shutdown(): void;
}

/** How long one transaction may run before it takes no more records. It grows with the queue. */
function sliceMs(waiting: number): number {
  return waiting >= LONG_QUEUE ? Infinity : SLICE_MS * Math.max(1, waiting / BATCH_SIZE);
}

/** The records counted as lost in this file, from every run since it was last cleared. */
export async function readStoredLosses(db: SqliteTraceDatabase): Promise<number> {
  const [row] = await db.query({ sql: `SELECT value FROM trace_counters WHERE name = 'dropped'` });
  return Number(row?.value ?? 0);
}

/** Commits as many of the records as fit the time, at least one, and returns how many. */
async function commitBatch(db: SqliteTraceDatabase, batch: readonly QueuedWrite[], dropped: number, budgetMs = Infinity): Promise<number> {
  let written = 0;
  const committed: (() => void)[] = [];
  await serializeTraceAccess(db, () => db.transaction({ work: async () => {
    const startedAt = performance.now();
    const owners: TraceOwners = new Map();
    written = 0;
    for (const create of batch) {
      const announce = await create(db, owners);
      if (announce !== undefined) committed.push(announce);
      written += 1;
      if (performance.now() - startedAt >= budgetMs) break;
    }
    // Persist overload losses with the same commit as the rows they accompany.
    if (dropped !== 0) await db.run({
      sql: `INSERT INTO trace_counters (name, value) VALUES ('dropped', ?)
        ON CONFLICT(name) DO UPDATE SET value = value + excluded.value`,
      params: [dropped],
    });
  } }));
  for (const announce of committed) {
    try { announce(); } catch { /* This record has already committed. */ }
  }
  return written;
}

/** One record of a batch was refused. The others must not be lost with it, so each gets its own
 * transaction; returns how many were refused and why the first one was. */
async function commitEach(options: WriterOptions, { opened, batch }: { opened: SqliteTraceDatabase; batch: readonly QueuedWrite[] }) {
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

/** A passive checkpoint never waits for another connection. A host's own database may refuse the
 * pragma; it then keeps its automatic checkpoint, so there is nothing to report. */
function checkpoint(options: WriterOptions, db: SqliteTraceDatabase): Promise<void> {
  return options.serialize(() => serializeTraceAccess(db, async () => {
    await db.exec({ sql: 'PRAGMA wal_checkpoint(PASSIVE)' });
  })).catch(() => {});
}

/** Moves the checkpoint out of `COMMIT`, where the app's requests would wait for it. The automatic
 * checkpoint stays behind as the limit for an app that never pauses. */
function createIdleCheckpoint(run: () => void) {
  let saved = 0;
  let timer: NodeJS.Timeout | undefined;
  return {
    saved(count: number) { saved += count; },
    busy() { clearTimeout(timer); },
    idle() {
      if (saved < CHECKPOINT_AFTER) return;
      timer = setTimeout(() => { saved = 0; run(); }, QUIET_MS);
      timer.unref();
    },
  };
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
    release() {
      for (const waiter of waiters.values()) waiter.resolve();
      waiters.clear();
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
  opened: SqliteTraceDatabase | undefined; batch: readonly QueuedWrite[]; cause: unknown;
}): Promise<number> {
  if (opened && refusesOneRecord(cause)) {
    const result = await commitEach(options, { opened, batch });
    if (result.refused !== 0) options.report({ error: new SqliteTraceFailure('record', result.cause, true) });
    return result.refused;
  }
  // Connection setup has already classified the failing phase and removed driver details.
  options.report({ error: cause instanceof SqliteTraceFailure ? cause : new SqliteTraceFailure('batch', cause, true) });
  // Count the entire rolled-back batch. Retrying automatically could spin on a broken disk.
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

/** Saves the losses no batch carried, then lets the connection go. */
async function closeConnection(options: WriterOptions, { link, unsaved }: {
  link: ReturnType<typeof sharedConnection>; unsaved: number;
}): Promise<void> {
  const db = link.current();
  if (db) {
    await saveLosses(options, { opened: db, count: unsaved });
    await options.close(db);
  }
  link.release();
  options.shutdown();
}

interface LossCounter { dropped: number; persisted: number }

async function commitQueued(db: SqliteTraceDatabase, batch: readonly QueuedWrite[], losses: LossCounter, budgetMs: number): Promise<number> {
  const reportedDrops = losses.dropped;
  const count = await commitBatch(db, batch, reportedDrops - losses.persisted, budgetMs);
  losses.persisted = reportedDrops;
  return count;
}

async function useConnection<T>(db: SqliteTraceDatabase, work: (db: SqliteTraceDatabase) => Promise<T>,
  losses: LossCounter, clearHistory: boolean): Promise<T> {
  const before = losses.dropped;
  const result = await work(db);
  // Losses arriving while the clear runs still belong to the new history.
  if (clearHistory) losses.persisted = before;
  return result;
}

function takeBatch(pending: QueuedWrite[], size: number): QueuedWrite[] {
  // Each privacy rewrite has its own fixed work limit, even when the ordinary queue is busy.
  const boundary = pending.slice(0, size).findIndex(write => write.isolated);
  return pending.splice(0, boundary < 0 ? size : Math.max(1, boundary));
}

function queueAccounting(pending: QueuedWrite[]) {
  const stats = { dropped: 0, refused: 0, cutShort: 0, failedToSave: 0, lastSavedAt: null as number | null };
  const losses: LossCounter = { dropped: 0, persisted: 0 };

  function accountForLoss(size: number, lost: number, cause: unknown, committed: boolean) {
    // Added after the wait: records refused at the door meanwhile are counted in `dropped` too.
    losses.dropped += lost;
    if (!committed) {
      if (refusesOneRecord(cause)) stats.refused += lost;
      else stats.failedToSave += lost;
      if (lost < size) stats.lastSavedAt = Date.now();
    }
  }

  function handleOverflow(create: QueuedWrite, closing: boolean): boolean {
    if (!closing && replaceRepeat(pending, create)) {
      stats.cutShort++;
      return true;
    }
    // A full queue still loses the individual receipt. Retain the observation
    // on a pending row of the same kind, even after another kind took its slot.
    if (!closing) coalesce(pending, create, 1);
    losses.dropped += 1;
    stats.dropped += 1;
    return false;
  }

  const counters = {
    recordingStats: () => ({ ...stats }),
    countCut: () => { stats.cutShort += 1; },
    countRefused: () => { stats.refused += 1; losses.dropped += 1; },
    droppedWrites: () => losses.dropped,
    countLost: (count = 1) => { losses.dropped += count; },
  };
  return { stats, losses, accountForLoss, handleOverflow, counters };
}

function createBatchWriter(options: WriterOptions, isClosing: () => boolean) {
  const pending: QueuedWrite[] = [];
  const incidents = new WeakSet<QueuedWrite>();
  const barrier = createFlushBarrier();
  const link = sharedConnection(options.connect);
  let using: Promise<void> = Promise.resolve();
  let pressure: SqliteTraceFailure | undefined;
  let inFlight = 0;
  const accounting = queueAccounting(pending);
  const { stats, losses, accountForLoss } = accounting;
  const quiet = createIdleCheckpoint(() => {
    const db = link.current();
    // Close waits for it, as for `use`, without retaining earlier results.
    if (db) using = Promise.allSettled([using, checkpoint(options, db)]).then(() => {});
  });

  function deferBatch(batch: QueuedWrite[], cause: unknown) {
    // Routine samples alone remain expendable under pressure. Preserve a whole incident batch.
    if (!batch.some(write => incidents.has(write))) return false;
    const failure = cause instanceof SqliteTraceFailure ? cause : new SqliteTraceFailure('batch', cause);
    if (failure.kind !== 'busy_locked' && failure.kind !== 'disk_full') return false;
    pending.unshift(...batch.splice(0));
    if (!pressure) options.report({ error: failure });
    pressure = failure;
    return true;
  }

  async function writeBatch() {
    // Measured before the batch leaves the queue.
    const budgetMs = sliceMs(pending.length);
    const batch = takeBatch(pending, barrier.batchSize());
    inFlight = batch.length;
    let committed = false;
    try {
      const opened = link.current() ?? await link.open();
      const written = await options.serialize(() => commitQueued(opened, batch, losses, budgetMs));
      committed = true;
      if (written) stats.lastSavedAt = Date.now();
      pressure = undefined;
      // What did not fit the slice goes back to the front, still in order.
      pending.unshift(...batch.splice(written));
      quiet.saved(written);
      await options.afterCommit(opened);
    } catch (cause) {
      if (!committed && !isClosing() && deferBatch(batch, cause)) return;
      pressure = undefined;
      // Records that were committed must never be written again.
      const lost = await lostRecords(options, { opened: committed ? undefined : link.current(), batch, cause });
      accountForLoss(batch.length, lost, cause, committed);
    } finally {
      inFlight = 0;
      barrier.complete(batch.length);
    }
  }

  function trackUse(result: Promise<unknown>) {
    // Close waits for it, so the connection is never closed under it.
    // Retaining the result would chain every prior read onto it.
    using = Promise.allSettled([using, result]).then(() => {});
  }

  return {
    pending, incidents, barrier, link, quiet, writeBatch, accounting, trackUse,
    get pressure() { return pressure; },
    get inFlight() { return inFlight; },
    get using() { return using; },
  };
}

export function createWriteQueue(options: WriterOptions) {
  let active: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let retry: NodeJS.Timeout | undefined;
  const writer = createBatchWriter(options, () => !!closing);
  const { pending, incidents, barrier, link, quiet, writeBatch } = writer;
  const { stats, losses, handleOverflow, counters } = writer.accounting;

  async function drain() {
    while (pending.length !== 0) {
      // Yield between batches even with a synchronous host driver.
      await setImmediate();
      await writeBatch();
      if (writer.pressure && !closing) {
        // A flush reports the end of this attempt. Keep the records charged against capacity.
        retry = setTimeout(resume, 250);
        retry.unref();
        active = undefined;
        barrier.release();
        return;
      }
    }
    active = undefined;
    if (!closing) quiet.idle();
  }

  function resume() {
    clearTimeout(retry);
    retry = undefined;
    if (pending.length) active ??= drain();
  }

  function flush() {
    if (retry) resume();
    return barrier.flush();
  }

  function enqueue(create: QueuedWrite, incident = false): boolean {
    const limit = incident ? CAPACITY : CAPACITY - INCIDENT_RESERVE;
    // A record offered after shutdown started is as lost as one refused under load.
    // Include in-flight writes so opening a slow database cannot bypass backpressure.
    if (closing || pending.length + writer.inFlight >= limit) {
      return handleOverflow(create, !!closing);
    }
    if (coalesce(pending, create)) {
      stats.cutShort++;
      // The group was counted, but no receipt exists for this particular ID.
      return false;
    }
    if (incident) incidents.add(create);
    pending.push(create);
    barrier.admit();
    quiet.busy();
    if (!retry) active ??= drain();
    return true;
  }

  /** Runs `work` on the writer's own connection, after everything already queued and between batches. */
  function use<T>(work: (db: SqliteTraceDatabase) => Promise<T>, clearHistory = false): Promise<T> {
    if (closing) return Promise.reject(new Error('The trace is closed.'));
    const result = flush().then(() => {
      // Never let a clear overtake records waiting for a retry.
      if (writer.pressure) throw writer.pressure;
      return link.open();
    })
      .then(opened => options.serialize(() => useConnection(opened, work, losses, clearHistory)));
    writer.trackUse(result);
    return result;
  }

  return {
    use,
    write: (create: () => Statement, incident = false) => enqueue(statements(() => [create()]), incident),
    writeGroup: (create: CreateStatements, incident = false) => enqueue(statements(create), incident),
    writeRecord: enqueue,
    ...counters,
    opened: link.opened,
    flush,
    close: () => {
      quiet.busy();
      resume();
      return closing ??= Promise.resolve(active).then(() => writer.using)
        .then(() => closeConnection(options, { link, unsaved: losses.dropped - losses.persisted }));
    },
  };
}
