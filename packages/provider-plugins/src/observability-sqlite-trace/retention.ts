import { serializeTraceAccess, type SqliteTraceDatabase, type SqliteTraceTags } from './contract.js';
import { pruneHeld } from './retention-pruning.js';
import { SqliteTraceFailure } from './failures.js';
import { createWithheldMaintenance } from './withheld-maintenance.js';
import { sqliteUsedBytes } from './used-bytes.js';

export interface TraceRetention {
  readonly maxAgeMs: number;
  readonly maxBytes: number;
}

// Maintenance can always run later, so it gives up on a held lock long before ordinary writes do:
// the driver is synchronous, and waiting for a lock stops the whole process.
const MAINTENANCE_LOCK_WAIT_MS = 250;

/** The caller must hold the connection, so no ordinary write runs with the shortened wait. */
async function withLockWait<T>(db: SqliteTraceDatabase, ms: number, work: () => T | Promise<T>): Promise<T> {
  const [row] = await db.query({ sql: 'PRAGMA busy_timeout' });
  const previous = Number(row?.timeout ?? 0);
  await db.exec({ sql: `PRAGMA busy_timeout = ${ms}` });
  try {
    return await work();
  } finally {
    await db.exec({ sql: `PRAGMA busy_timeout = ${previous}` });
  }
}

/** Never waits on other connections: a busy checkpoint is simply retried by a later pass. */
function checkpoint(db: SqliteTraceDatabase) {
  return withLockWait(db, 0, () => db.query({ sql: 'PRAGMA wal_checkpoint(TRUNCATE)' }));
}

/**
 * Committed WAL frames are recycled once, before the first pressure decision. The pages in use
 * already include what is still in the log, and deleting rows cannot shrink a log that another
 * connection is pinning, so the log's file size is not counted against the budget.
 */
function measureUsedBytes(db: SqliteTraceDatabase): () => Promise<number> {
  let recycled = false;
  return async () => {
    // Recycle committed WAL frames before making any pressure decision.
    if (!recycled) await checkpoint(db);
    recycled = true;
    return sqliteUsedBytes({ db });
  };
}

/** Returns freed pages to the filesystem, once after a pass that removed rows. */
export async function reclaim(db: SqliteTraceDatabase): Promise<void> {
  await db.exec({ sql: 'PRAGMA incremental_vacuum(64)' });
  await checkpoint(db);
}

interface MaintenanceOptions {
  tags: SqliteTraceTags;
  retention: TraceRetention | (() => TraceRetention);
  serialize<T>(work: () => Promise<T>): Promise<T>;
  report(input: { error: unknown }): void;
  /** Removal that runs ahead of the shared size pass, so that pass measures what is left. */
  pruneFirst?: ((db: SqliteTraceDatabase, required: { keepGoing: () => boolean }) => Promise<number>) | undefined;
  /** More age-based removal, run while the pass still holds the connection. */
  alsoPrune?: ((db: SqliteTraceDatabase, required: { before: number; keepGoing: () => boolean }) => Promise<number>) | undefined;
}

const PRUNE_INTERVAL_MS = 60 * 60 * 1_000;
const RETRY_INTERVAL_MS = 1_000;
const FAILURE_RETRY_MS = 60 * 1_000;
/** A pass stops starting new batches after this long. It always runs at least one. */
const PASS_BUDGET_MS = 50;
/** The pause after a pass is at least this many times its duration, so maintenance stays near a tenth of the process's time. */
const BACKOFF_FACTOR = 10;

export function createRetentionMaintenance({ tags, retention, serialize, report, pruneFirst, alsoPrune }: MaintenanceOptions) {
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void> | undefined;
  const maintainWithheld = createWithheldMaintenance();
  let started = false;
  let stopped = false;

  function schedule(db: SqliteTraceDatabase, delay: number) {
    // Disposal can race a maintenance pass that is still committing its last deletion.
    if (stopped) return;
    timer = setTimeout(() => { void prune(db); }, delay);
    timer.unref();
  }

  async function pass(db: SqliteTraceDatabase): Promise<number> {
    const startedAt = performance.now();
    const keepGoing = () => !stopped && performance.now() - startedAt < PASS_BUDGET_MS;
    const retry = await serializeTraceAccess(db, () => withLockWait(db, MAINTENANCE_LOCK_WAIT_MS, async () => {
      const limits = typeof retention === 'function' ? retention() : retention;
      const first = await pruneFirst?.(db, { keepGoing }) ?? 0;
      const result = await pruneHeld({ db, tags, ...limits, nowMs: Date.now(), usedBytes: measureUsedBytes(db),
        includeStandalone: true, everyTag: true, keepGoing });
      const extra = await alsoPrune?.(db, { before: Date.now() - limits.maxAgeMs, keepGoing }) ?? 0;
      const withholding = await maintainWithheld(db, { before: Date.now() - limits.maxAgeMs, keepGoing });
      const shouldResume = withholding || result.pending || !keepGoing() || (result.overBudget && result.removed > 0);
      if (first + result.removed + extra > 0) await reclaim(db);
      return shouldResume;
    }));
    // Continue after yielding to writers if a bounded pass made progress and more work remains.
    if (!retry) return PRUNE_INTERVAL_MS;
    return Math.max(RETRY_INTERVAL_MS, Math.ceil((performance.now() - startedAt) * BACKOFF_FACTOR));
  }

  function prune(db: SqliteTraceDatabase) {
    // A busy or failed pass is retried soon; a finished one replaces this delay.
    let delay = FAILURE_RETRY_MS;
    active = serialize(async () => { delay = await pass(db); })
      .catch(cause => report({ error: new SqliteTraceFailure('retention', cause) })).finally(() => {
        active = undefined;
        schedule(db, delay);
      });
    return active;
  }

  return {
    start(db: SqliteTraceDatabase) {
      if (started) return undefined;
      started = true;
      return prune(db);
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await active;
    },
  };
}
