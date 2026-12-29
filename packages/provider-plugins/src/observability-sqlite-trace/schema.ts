import { ensureSampleColumns } from './signal-tables.js';
import { orFallback } from '@jini-ai/core/errors/idioms';
import type { SqliteTraceDatabase } from './contract.js';
import { ensureWithheldIndexes, ensureWithheldSchema } from './withheld-schema.js';

const SCHEMA_VERSION = 5;
const TABLES = ['runs', 'turns', 'tool_calls', 'spans', 'errors', 'resource_samples'] as const;

class UnsupportedTraceSchemaError extends RangeError {
  readonly code = 'sqlite_trace_unsupported_schema' as const;
}
class NotATraceFileError extends Error {
  readonly code = 'sqlite_trace_not_a_trace_file' as const;
}

/** One row: how many tables the file holds, and how many of them are the trace store's own. Each of
 * its tables, in every version, has a `scenario` column, which tells them from an application's
 * `errors` or `tool_calls`. */
export const TRACE_FILE_SQL = `SELECT count(*) AS tables,
  sum(name IN (${TABLES.map(table => `'${table}'`).join(', ')})
    AND EXISTS (SELECT 1 FROM pragma_table_info(held.name) WHERE name = 'scenario')) AS own
  FROM sqlite_schema AS held WHERE type = 'table' AND name NOT LIKE 'sqlite~_%' ESCAPE '~'`;

/** Refuse some other program's database before anything is written to it. An empty file passes. */
export function validateTraceFile(row: unknown): void {
  const { tables, own } = (row ?? {}) as { tables?: unknown; own?: unknown };
  if (Number(tables ?? 0) > 0 && Number(own ?? 0) === 0) {
    throw new NotATraceFileError('The file holds tables and none of them is a trace table.');
  }
}

/** The same refusal through the store's driver. A host's own opener reaches only this one. */
export async function assertTraceFile({ db }: { db: SqliteTraceDatabase }): Promise<void> {
  // Set first: another connection may hold the lock while this one reads the table list.
  await db.exec({ sql: 'PRAGMA busy_timeout = 5000' });
  validateTraceFile((await db.query({ sql: TRACE_FILE_SQL }))[0]);
}

/** Five tables, one per trace concept; every one carries the tag columns. */
const SCHEMA_V1: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS runs (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL, trace_id TEXT NOT NULL,
    run_id TEXT, agent_id TEXT, provider TEXT, model TEXT, session_id TEXT, started_at INTEGER, ended_at INTEGER,
    outcome TEXT, error_message TEXT, error_code TEXT, input_chars INTEGER, input_text TEXT, tags TEXT NOT NULL DEFAULT '[]',
    parent_trace_id TEXT, parent_span_id TEXT, turns INTEGER, tool_calls INTEGER, tool_errors INTEGER,
    input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL, PRIMARY KEY (app, scenario, "commit", trace_id))`,
  `CREATE TABLE IF NOT EXISTS turns (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
    trace_id TEXT NOT NULL, turn_id TEXT NOT NULL, turn_index INTEGER, started_at INTEGER, ended_at INTEGER, model TEXT,
    input_chars INTEGER, input_text TEXT, output_chars INTEGER, output_text TEXT, reasoning_chars INTEGER,
    reasoning_text TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
    reasoning_tokens INTEGER, cost_usd REAL, cost_source TEXT, ttft_ms INTEGER, stop_reason TEXT, error_message TEXT,
    error_code TEXT, tool_call_count INTEGER, PRIMARY KEY (app, scenario, "commit", trace_id, turn_id))`,
  `CREATE TABLE IF NOT EXISTS tool_calls (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
    trace_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, turn_id TEXT NOT NULL, name TEXT NOT NULL,
    input_chars INTEGER, input_text TEXT, output_chars INTEGER, output_text TEXT, is_error INTEGER NOT NULL DEFAULT 0,
    error_class TEXT, failure_stage TEXT, started_at INTEGER NOT NULL, ended_at INTEGER,
    PRIMARY KEY (app, scenario, "commit", trace_id, tool_call_id))`,
  `CREATE TABLE IF NOT EXISTS spans (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
    span_id TEXT NOT NULL, trace_id TEXT, parent_span_id TEXT, kind TEXT NOT NULL, name TEXT NOT NULL,
    started_at INTEGER NOT NULL, ended_at INTEGER, outcome TEXT, failed INTEGER NOT NULL DEFAULT 0,
    attributes TEXT NOT NULL DEFAULT '{}', error_type TEXT, error_message TEXT,
    PRIMARY KEY (app, scenario, "commit", span_id))`,
  `CREATE TABLE IF NOT EXISTS errors (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
    error_id TEXT NOT NULL, operation TEXT NOT NULL, label TEXT, level TEXT, trace_id TEXT, span_id TEXT,
    message TEXT NOT NULL, stack TEXT, attributes TEXT NOT NULL DEFAULT '{}', occurred_at INTEGER NOT NULL,
    PRIMARY KEY (app, scenario, "commit", error_id))`,
  `CREATE INDEX IF NOT EXISTS runs_by_trace ON runs (app, scenario, "commit", trace_id)`,
  `CREATE INDEX IF NOT EXISTS turns_by_trace ON turns (app, scenario, "commit", trace_id)`,
  `CREATE INDEX IF NOT EXISTS tool_calls_by_trace ON tool_calls (app, scenario, "commit", trace_id)`,
  `CREATE INDEX IF NOT EXISTS spans_by_trace ON spans (app, scenario, "commit", trace_id)`,
  `CREATE INDEX IF NOT EXISTS errors_by_time ON errors (app, scenario, "commit", occurred_at)`,
];

/** v2: memory and payload observability (owner ask 2026-12-15, after the 1.5 GB chat incident).
 * `resource_samples` is the RSS/heap timeline; the added columns make a cut payload visible on the
 * row that carried it, and `errors.code`/`details` hold a guard's own evidence. */
const SCHEMA_V2: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS resource_samples (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
    ts INTEGER NOT NULL, role TEXT NOT NULL, pid INTEGER NOT NULL,
    rss INTEGER, heap_used INTEGER, external INTEGER, array_buffers INTEGER,
    sqlite_memory_used INTEGER, event_log_retained_bytes INTEGER,
    trace_id TEXT, run_id TEXT, turn_id TEXT)`,
  // A process reading can belong to several traces. Normalize NULL for idle and between-turn upserts.
  `CREATE UNIQUE INDEX IF NOT EXISTS resource_samples_by_context ON resource_samples
    (app, scenario, "commit", ts, role, pid, ifnull(trace_id, ''), ifnull(run_id, ''), ifnull(turn_id, ''))`,
  `CREATE INDEX IF NOT EXISTS resource_samples_by_trace ON resource_samples (app, scenario, "commit", trace_id, ts)`,
  `ALTER TABLE tool_calls ADD COLUMN input_bytes INTEGER`,
  `ALTER TABLE tool_calls ADD COLUMN output_bytes INTEGER`,
  `ALTER TABLE tool_calls ADD COLUMN image_count INTEGER`,
  `ALTER TABLE tool_calls ADD COLUMN image_bytes INTEGER`,
  `ALTER TABLE turns ADD COLUMN raw_frames INTEGER`,
  `ALTER TABLE turns ADD COLUMN raw_bytes INTEGER`,
  `ALTER TABLE turns ADD COLUMN events_json_bytes INTEGER`,
  `ALTER TABLE errors ADD COLUMN code TEXT`,
  `ALTER TABLE errors ADD COLUMN details TEXT`,
];

// Recreate the owned tables from the canonical definitions with the same column order.
const V2_STATEMENTS = [...SCHEMA_V1, ...SCHEMA_V2];
const STRICT_TABLES = V2_STATEMENTS.filter(sql => sql.startsWith('CREATE TABLE')).map(sql => `${sql} STRICT`);
const V2_COLUMNS = SCHEMA_V2.filter(sql => sql.startsWith('ALTER TABLE'));
const INDEXES = V2_STATEMENTS.filter(sql => sql.includes(' INDEX '));
const INCIDENT_TABLES = [
  'CREATE TABLE IF NOT EXISTS trace_counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT',
  'ALTER TABLE errors ADD COLUMN synthetic INTEGER NOT NULL DEFAULT 0 CHECK (synthetic IN (0, 1))',
];
/** v4: bridge and delegated tool-use ids, so a tool call row joins the bridge's own correlation ids. */
const SCHEMA_V4: readonly string[] = [
  'ALTER TABLE tool_calls ADD COLUMN bridge_tool_use_id TEXT',
  'ALTER TABLE tool_calls ADD COLUMN delegated_tool_use_id TEXT',
];
const SCHEMA_V5 = [
  'ALTER TABLE tool_calls ADD COLUMN abandoned INTEGER NOT NULL DEFAULT 0 CHECK (abandoned IN (0, 1))',
];
const FRESH_SCHEMA = [...STRICT_TABLES, ...V2_COLUMNS, ...INDEXES, ...INCIDENT_TABLES, ...SCHEMA_V4, ...SCHEMA_V5];
const SCHEMA_V3 = [
  ...TABLES.map(table => `ALTER TABLE ${table} RENAME TO trace_v2_${table}`),
  ...STRICT_TABLES,
  ...V2_COLUMNS,
  ...TABLES.flatMap(table => [
    `INSERT INTO ${table} SELECT * FROM trace_v2_${table}`,
    `DROP TABLE trace_v2_${table}`,
  ]),
  ...INDEXES,
  ...INCIDENT_TABLES,
];

/** Every schema version's statements, applied in order from the file's stored `user_version`. */
const MIGRATIONS: Readonly<Record<number, readonly string[]>> = { 1: SCHEMA_V1, 2: SCHEMA_V2, 3: SCHEMA_V3, 4: SCHEMA_V4, 5: SCHEMA_V5 };

/** Validate the stored version before changing the database file. */
export function validateTraceSchemaVersion(value: unknown): number {
  const version = Number(value ?? 0);
  if (!Number.isInteger(version) || version < 0 || version > SCHEMA_VERSION) {
    throw new UnsupportedTraceSchemaError(`Unsupported SQLite trace schema version: ${version}`);
  }
  return version;
}

/** The file's schema version; a version this build does not know is refused, never guessed at. */
async function storedVersion({ db }: { db: SqliteTraceDatabase }): Promise<number> {
  const rows = await db.query({ sql: 'PRAGMA user_version' });
  return validateTraceSchemaVersion(rows[0]?.user_version);
}

async function upgrade(db: SqliteTraceDatabase, from: number): Promise<void> {
  // A new file can create its final tables directly without copying empty legacy tables.
  if (from === 0) {
    for (const sql of FRESH_SCHEMA) await db.exec({ sql });
    return;
  }
  for (let version = from + 1; version <= SCHEMA_VERSION; version += 1) {
    for (const sql of MIGRATIONS[version] ?? []) await db.exec({ sql });
  }
}

// Retention reads the oldest rows of each table in the order of these, without sorting the table.
// Additive, so they need no schema version bump: older installed versions can still open the file.
// resource_samples needs none: its context index is already in time order.
// They are partial so that only a query bounding the time column can use them: without that, SQLite
// prefers them over the trace_id indexes for some lookups and walks a whole partition.
const RETENTION_INDEXES = [
  `CREATE INDEX IF NOT EXISTS runs_by_ended ON runs (app, scenario, "commit", ended_at, trace_id)
    WHERE ended_at IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS turns_by_ended ON turns (app, scenario, "commit", ended_at)
    WHERE ended_at IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS tool_calls_by_ended ON tool_calls (app, scenario, "commit", ended_at)
    WHERE ended_at IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS spans_by_ended ON spans (app, scenario, "commit", ended_at)
    WHERE ended_at IS NOT NULL`,
  // The provider's retention reads the oldest rows across every tag tuple, so these omit the tags.
  'CREATE INDEX IF NOT EXISTS runs_by_age ON runs (ended_at, trace_id) WHERE ended_at IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS turns_by_age ON turns (ended_at) WHERE ended_at IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS tool_calls_by_age ON tool_calls (ended_at) WHERE ended_at IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS spans_by_age ON spans (ended_at) WHERE ended_at IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS errors_by_age ON errors (occurred_at)',
  'CREATE INDEX IF NOT EXISTS resource_samples_by_age ON resource_samples (ts)',
  // Timing reports read one time window, across every tag tuple. Not partial: the column is never
  // null, and SQLite would not use a partial index for a range on it.
  'CREATE INDEX IF NOT EXISTS spans_by_started ON spans (started_at)',
  'CREATE INDEX IF NOT EXISTS runs_by_started ON runs (started_at)',
];

async function ensureActiveIndexes(db: SqliteTraceDatabase): Promise<void> {
  const trace = 'app, scenario, "commit", trace_id';
  const active = 'ended_at IS NULL';
  const tools = active + ' AND abandoned = 0';
  for (const [name, table, columns, where] of [
    ['spans_active_trace', 'spans', trace, active],
    ['turns_active_trace', 'turns', trace, active],
    ['tool_calls_active_started', 'tool_calls', trace + ', started_at', tools],
    ['tool_calls_active_results', 'tool_calls', trace, tools + ' AND (is_error <> 0 OR output_chars IS NOT NULL)'],
  ] as const) {
    await orFallback({
      work: () => ensureLookupIndex(db, name, table, columns, where), fallback: undefined, step: 'sqlite-trace.active-index',
    });
  }
}

export async function ensureLookupIndex(db: SqliteTraceDatabase, name: string, table: string, columns: string, where?: string): Promise<void> {
  const sql = `CREATE INDEX IF NOT EXISTS ${name} ON ${table} (${columns})${where === undefined ? '' : ' WHERE ' + where}`;
  const existing = await db.query({ sql: "SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = ?", params: [name] });
  if (existing.length > 0) return;
  if (db.buildIndex !== undefined && (await db.query({ sql: `SELECT 1 FROM ${table} LIMIT 1` })).length > 0) {
    await db.buildIndex({ sql });
  } else {
    await db.exec({ sql });
  }
}

const TURN_TIMING_AND_USAGE_COLUMNS = ['first_event_ms', 'total_tokens'] as const;

async function missingTurnColumns(db: SqliteTraceDatabase) {
  const columns = await db.query({ sql: 'PRAGMA table_info(turns)' });
  return TURN_TIMING_AND_USAGE_COLUMNS.filter(name => !columns.some(column => column.name === name));
}

// Additive and nullable, so it needs no schema version bump: older installed versions name the columns
// they write and can still open the file.
async function ensureTurnColumns(db: SqliteTraceDatabase): Promise<void> {
  if ((await missingTurnColumns(db)).length === 0) return;
  await db.transaction({ work: async () => {
    // Another process may have added the columns while this one waited for the write lock.
    for (const name of await missingTurnColumns(db)) await db.exec({ sql: `ALTER TABLE turns ADD COLUMN ${name} INTEGER` });
  } });
}

// Additive, so they need no schema version bump either: older installed versions name the columns
// they write. Each mark is separate from `synthetic`, which marks a placeholder a real cause replaces.
// `provisional` marks a row saved under an ID someone outside supplied: a later report replaces it.
const ERROR_COLUMNS: Readonly<Record<string, string>> = {
  self_test: 'INTEGER NOT NULL DEFAULT 0 CHECK (self_test IN (0, 1))',
  provisional: 'INTEGER CHECK (provisional IN (0, 1))',
};

async function missingErrorColumns(db: SqliteTraceDatabase): Promise<readonly string[]> {
  const columns = await db.query({ sql: 'PRAGMA table_info(errors)' });
  return Object.keys(ERROR_COLUMNS).filter(name => !columns.some(column => column.name === name));
}

async function ensureErrorColumns(db: SqliteTraceDatabase): Promise<void> {
  if ((await missingErrorColumns(db)).length === 0) return;
  await db.transaction({ work: async () => {
    // Another process may have added them while this one waited for the write lock.
    for (const name of await missingErrorColumns(db)) await db.exec({ sql: `ALTER TABLE errors ADD COLUMN ${name} ${ERROR_COLUMNS[name]}` });
  } });
}

// Diagnostic messages are separate from optional full capture. Older rows have no marker proving
// whether a message was originally captured as content, so readers use their safe labels.
const DIAGNOSTIC_TABLES = ['runs', 'turns', 'tool_calls', 'errors'] as const;

async function missingDiagnostics(db: SqliteTraceDatabase) {
  const tables = await db.query({ sql: `SELECT source.value AS name FROM json_each(?) source
    WHERE NOT EXISTS (SELECT 1 FROM pragma_table_info(source.value) WHERE name = 'diagnostic_message')`,
    params: [JSON.stringify(DIAGNOSTIC_TABLES)] });
  return DIAGNOSTIC_TABLES.filter(table => tables.some(row => row.name === table));
}

async function ensureDiagnosticColumns(db: SqliteTraceDatabase): Promise<void> {
  if ((await missingDiagnostics(db)).length === 0) return;
  await db.transaction({ work: async () => {
    for (const table of await missingDiagnostics(db)) await db.exec({ sql: `ALTER TABLE ${table} ADD COLUMN diagnostic_message TEXT` });
  } });
}

async function ensureChildThreadColumn(db: SqliteTraceDatabase): Promise<void> {
  const present = async () => (await db.query({ sql: "SELECT 1 FROM pragma_table_info('tool_calls') WHERE name = 'child_threads_json'" })).length > 0;
  if (await present()) return;
  await db.transaction({ work: async () => {
    if (!(await present())) await db.exec({ sql: 'ALTER TABLE tool_calls ADD COLUMN child_threads_json TEXT' });
  } });
}

/** Runs the versioned migrations once per file, inside one transaction. */
export async function migrate({ db, retentionAge }: { db: SqliteTraceDatabase; retentionAge?: number | undefined }): Promise<void> {
  // Per-connection, not stored: two provider instances may open the same file.
  await db.exec({ sql: 'PRAGMA busy_timeout = 5000' });
  if ((await storedVersion({ db })) < SCHEMA_VERSION) await db.transaction({ work: async () => {
    // A different process may have migrated the file while we acquired the write lock.
    const from = await storedVersion({ db });
    if (from === SCHEMA_VERSION) return;
    await upgrade(db, from);
    // A PRAGMA takes no parameters; the value is this module's own integer constant.
    await db.exec({ sql: `PRAGMA user_version = ${SCHEMA_VERSION}` });
  } });
  await ensureTurnColumns(db);
  await ensureErrorColumns(db);
  await ensureDiagnosticColumns(db);
  await ensureChildThreadColumn(db);
  await ensureSampleColumns(db);
  await ensureTestRunColumn(db);
  // Additive and idempotent for files already on v1 as well as fresh installs.
  // Also repairs the index on a v2 file created before the session lookup was added.
  await db.exec({ sql: `CREATE INDEX IF NOT EXISTS runs_by_session
    ON runs (app, scenario, "commit", session_id, started_at DESC, trace_id)` });
  for (const sql of RETENTION_INDEXES) await db.exec({ sql });
  // A drill-down has a trace id and no tags, which spans_by_trace cannot search.
  await ensureLookupIndex(db, 'spans_by_trace_id', 'spans', 'trace_id');
  // The same drill-down projects AI turns and calls without knowing their tag partition.
  await ensureLookupIndex(db, 'turns_by_trace_id', 'turns', 'trace_id');
  await ensureLookupIndex(db, 'tool_calls_by_trace_id', 'tool_calls', 'trace_id');
  await ensureLookupIndex(db, 'runs_by_parent_trace', 'runs', 'app, scenario, "commit", parent_trace_id');
  // Evidence picks at most one error within the owner's time range, directly from the index.
  await ensureLookupIndex(db, 'errors_by_owned_trace', 'errors', 'app, scenario, "commit", trace_id, occurred_at');
  await ensureWithheldSchema(db, retentionAge);
  await ensureWithheldIndexes(db, ensureLookupIndex);
  await ensureActiveIndexes(db);
}

async function ensureTestRunColumn(db: SqliteTraceDatabase): Promise<void> {
  await db.transaction({ work: async () => {
    const found = await db.query({ sql: "SELECT 1 FROM pragma_table_info('spans') WHERE name = 'test_run_name'" });
    // Recheck under the writer lock because several test hosts may open one file.
    if (found.length === 0) await db.exec({ sql: 'ALTER TABLE spans ADD COLUMN test_run_name TEXT' });
  } });
}
