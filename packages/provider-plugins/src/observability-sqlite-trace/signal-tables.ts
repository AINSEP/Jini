/**
 * @file The tables beside the trace that hold observability signals. Each one is created with its
 * first row, not by the versioned migrations: a file that gets no such signal keeps its shape, and an
 * older version of this package keeps opening one that did.
 */
import { deleteBatches } from './delete-batches.js';
import type { SqliteTraceDatabase } from './contract.js';
import type { Statement } from './statements.js';

interface SignalTable {
  /** The column a row is aged by. */
  readonly time: string;
  readonly columns: string;
  readonly key?: string;
  /** Besides the one on `time`. */
  readonly indexes?: readonly string[];
}

const TABLES = {
  job_runs: {
    time: 'at',
    columns: `job_id TEXT NOT NULL, attempt INTEGER NOT NULL, name TEXT NOT NULL, queue TEXT, state TEXT NOT NULL,
      max_attempts INTEGER, enqueued_at INTEGER, started_at INTEGER, ended_at INTEGER, error_code TEXT, trace_id TEXT,
      at INTEGER NOT NULL`,
    key: 'job_id, attempt',
    // Which attempt of a job is the latest is asked across tags: an update changes the commit tag.
    indexes: ['state', 'job_id'],
  },
  startup_steps: {
    time: 'started_at',
    columns: `step TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, started_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL, outcome TEXT NOT NULL, error_code TEXT`,
    key: 'step, name, role, started_at',
  },
  freezes: {
    time: 'at',
    columns: 'at INTEGER NOT NULL, role TEXT NOT NULL, operation TEXT, duration_ms INTEGER NOT NULL',
  },
  page_paints: {
    time: 'at',
    columns: `at INTEGER NOT NULL, page TEXT NOT NULL, first_content_ms INTEGER, largest_content_ms INTEGER,
      navigation TEXT, first_byte_ms INTEGER, interaction_delay_ms INTEGER, layout_shift REAL`,
  },
  // Beside `resource_samples`, not a column on it: that table's columns are fixed by the schema version.
  process_samples: {
    time: 'at',
    columns: `at INTEGER NOT NULL, role TEXT NOT NULL, pid INTEGER, rss INTEGER, heap_used INTEGER,
      external INTEGER, array_buffers INTEGER, cpu_cores REAL`,
  },
  run_timings: {
    time: 'at',
    columns: `trace_id TEXT NOT NULL, run_id TEXT NOT NULL, waited_ms INTEGER, first_reply_ms INTEGER,
      approval_wait_ms INTEGER, at INTEGER NOT NULL`,
    key: 'trace_id',
  },
  run_retries: {
    time: 'at',
    columns: `trace_id TEXT NOT NULL, run_id TEXT NOT NULL, attempt INTEGER NOT NULL, at INTEGER NOT NULL,
      error_code TEXT, delay_ms INTEGER`,
    key: 'trace_id, attempt',
  },
  error_facts: {
    time: 'occurred_at',
    columns: `error_id TEXT NOT NULL, group_id TEXT NOT NULL, grouped_by TEXT NOT NULL, origin TEXT, type TEXT NOT NULL,
      code TEXT, file TEXT, line INTEGER, function_name TEXT, synthetic INTEGER NOT NULL, occurred_at INTEGER NOT NULL`,
    key: 'error_id',
  },
} as const satisfies Readonly<Record<string, SignalTable>>;

export type SignalTableName = keyof typeof TABLES;

/** The column each signal table is aged by. */
export const SIGNAL_TIMES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(TABLES).map(([name, { time }]) => [name, time]),
);

/** What has to run before the first row of a table; each statement does nothing the second time. */
export function createSignalTable(name: SignalTableName): readonly Statement[] {
  const { time, columns, key, indexes = [] }: SignalTable = TABLES[name];
  const primary = key === undefined ? '' : `, PRIMARY KEY (app, scenario, "commit", ${key})`;
  return [
    { sql: `CREATE TABLE IF NOT EXISTS ${name} (
      app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL, launch_id TEXT, ${columns}${primary}
    ) STRICT`, params: [] },
    ...[time, ...indexes].map(column => ({
      sql: `CREATE INDEX IF NOT EXISTS ${name}_by_${column} ON ${name} (${column})`, params: [],
    })),
  ];
}

/** The names of the tables a file holds. */
export async function tableNames(db: SqliteTraceDatabase): Promise<ReadonlySet<string>> {
  const rows = await db.query({ sql: "SELECT name FROM sqlite_master WHERE type = 'table'" });
  return new Set(rows.map(row => String(row.name)));
}

/** Removes signal rows, all or those from before a time, and returns how many. */
export async function removeSignalRows(db: SqliteTraceDatabase, before: number | undefined, keepGoing?: () => boolean): Promise<number> {
  const present = await tableNames(db);
  let removed = 0;
  for (const [name, { time }] of Object.entries(TABLES)) {
    if (!present.has(name)) continue;
    removed += await deleteBatches(db, before === undefined
      ? { table: name }
      : { table: name, where: `${time} < ?`, params: [before] }, keepGoing, true);
  }
  return removed;
}
