import { orFallback } from '@jini-ai/core/errors/idioms';
import type { SqliteTraceDatabase } from './contract.js';
import { TEXT_COLUMNS } from './evidence-masking.js';
import { LINKED_TABLES } from './stored-evidence.js';
import { tableNames } from './signal-tables.js';

export const WITHHELD = 'withheld_traces';
export const LEGACY_WITHHELD = 'trace_pending_masks';
export const WITHHELD_AGE = 'withheld_max_age';
/** Files may be shared by providers with different retention settings. */
export const WITHHELD_MIN_AGE = 60 * 24 * 60 * 60 * 1_000;

export const SWEEP_COMPLETE = Object.keys(TEXT_COLUMNS).length;

const TABLE = `CREATE TABLE IF NOT EXISTS ${WITHHELD} (
  app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL, trace_id TEXT NOT NULL,
  owner_token TEXT, created_at INTEGER NOT NULL, sweep_table INTEGER NOT NULL DEFAULT 0, sweep_rowid INTEGER,
  PRIMARY KEY (app, scenario, "commit", trace_id)
) STRICT`;

export async function ensureWithheldSchema(db: SqliteTraceDatabase, maxAgeMs?: number): Promise<void> {
  await db.transaction({ work: async () => {
    await db.exec({ sql: TABLE });
    const fields = await db.query({ sql: "SELECT 1 FROM pragma_table_info('errors') WHERE name = 'run_failure'" });
    if (fields.length === 0) await db.exec({ sql: 'ALTER TABLE errors ADD COLUMN run_failure INTEGER NOT NULL DEFAULT 0' });
    await migrateMarkers(db);
    if (maxAgeMs !== undefined && maxAgeMs > WITHHELD_MIN_AGE) await db.run({
      sql: `INSERT INTO trace_counters (name, value) VALUES ('${WITHHELD_AGE}', ?)
        ON CONFLICT(name) DO UPDATE SET value = max(value, excluded.value)`,
      params: [maxAgeMs],
    });
  } });
}

async function migrateMarkers(db: SqliteTraceDatabase): Promise<void> {
  const found = await db.query({
    sql: "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", params: [LEGACY_WITHHELD],
  });
  if (found.length === 0) return;
  // The marker names a trace and the work item. Report secrets are never saved in it.
  await db.run({
    sql: `INSERT INTO ${WITHHELD} (app, scenario, "commit", trace_id, created_at)
      SELECT app, scenario, "commit", trace_id, ? FROM ${LEGACY_WITHHELD} WHERE 1
      ON CONFLICT (app, scenario, "commit", trace_id) DO UPDATE SET
      owner_token = NULL, sweep_table = 0, sweep_rowid = NULL`,
    params: [Date.now()],
  });
  await db.exec({ sql: `DROP TABLE ${LEGACY_WITHHELD}` });
}

export async function ensureWithheldIndexes(db: SqliteTraceDatabase, ensure: (
  db: SqliteTraceDatabase, name: string, table: string, columns: string, where?: string,
) => Promise<void>): Promise<void> {
  const columns = 'app, scenario, "commit", trace_id';
  const present = await tableNames(db);
  for (const table of LINKED_TABLES) {
    if (present.has(table)) await orFallback({
      work: () => ensure(db, `${table}_by_trace`, table, columns), fallback: undefined, step: 'sqlite-trace.evidence-index',
    });
  }
  await db.exec({ sql: `CREATE INDEX IF NOT EXISTS withheld_by_age ON ${WITHHELD} (created_at)` });
  await db.exec({ sql: `CREATE INDEX IF NOT EXISTS withheld_without_owner ON ${WITHHELD} (owner_token) WHERE owner_token IS NULL` });
  await db.exec({ sql: `CREATE INDEX IF NOT EXISTS withheld_by_sweep ON ${WITHHELD} (created_at) WHERE owner_token IS NULL AND sweep_table < ${SWEEP_COMPLETE}` });
}
