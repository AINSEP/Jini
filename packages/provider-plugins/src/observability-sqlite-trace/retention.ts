import { stat } from 'node:fs/promises';
import type { SqliteTraceDatabase, SqliteTraceTags } from './contract.js';
import { pruneCompletedTraces } from './reader.js';

export interface TraceRetention {
  readonly maxAgeMs: number;
  readonly maxBytes: number;
}

class SqliteTraceRetentionError extends Error {
  readonly code = 'sqlite_trace_retention_failed' as const;

  constructor(cause: unknown) {
    super('The SQLite trace writer could not apply retention to its trace database.', { cause });
  }
}

async function walBytes(path: string): Promise<number> {
  try {
    return (await stat(path + '-wal')).size;
  } catch (error) {
    // Rollback-journal databases and SQLite memory databases have no WAL.
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return 0;
    throw error;
  }
}

async function usedBytes(db: SqliteTraceDatabase, path: string): Promise<number> {
  // Recycle committed WAL frames before making any pressure decision.
  await db.exec({ sql: 'PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE)' });
  const [pages] = await db.query({
    sql: `SELECT (page_count - freelist_count) * page_size AS bytes
      FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()`,
  });
  return Number(pages?.bytes) + await walBytes(path);
}

interface MaintenanceOptions {
  path: string;
  tags: SqliteTraceTags;
  retention: TraceRetention;
  serialize<T>(work: () => Promise<T>): Promise<T>;
  report(input: { error: unknown }): void;
}

const PRUNE_INTERVAL_MS = 60 * 60 * 1_000;
const RETRY_INTERVAL_MS = 1_000;

export function createRetentionMaintenance({ path, tags, retention, serialize, report }: MaintenanceOptions) {
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void> | undefined;
  let started = false;
  let stopped = false;

  function schedule(db: SqliteTraceDatabase, delay: number) {
    // Disposal can race a maintenance pass that is still committing its last deletion.
    if (stopped) return;
    timer = setTimeout(() => { void prune(db); }, delay);
    timer.unref();
  }

  function prune(db: SqliteTraceDatabase) {
    let delay = PRUNE_INTERVAL_MS;
    active = serialize(async () => {
      const { overBudget, removed } = await pruneCompletedTraces({ db, tags, ...retention, nowMs: Date.now(),
        usedBytes: () => usedBytes(db, path), includeStandalone: true });
      // Continue after yielding to writers if a bounded pass made progress and more work remains.
      if (overBudget && removed > 0) delay = RETRY_INTERVAL_MS;
    }).catch(cause => report({ error: new SqliteTraceRetentionError(cause) })).finally(() => {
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
