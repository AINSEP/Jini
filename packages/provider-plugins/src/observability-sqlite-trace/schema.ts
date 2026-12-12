import type { SqliteTraceDatabase } from './contract.js';

const SCHEMA_VERSION = 1;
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

async function needsMigration({ db }: { db: SqliteTraceDatabase }): Promise<boolean> {
  const rows = await db.query({ sql: 'PRAGMA user_version' });
  const version = Number(rows[0]?.user_version ?? 0);
  if (version === SCHEMA_VERSION) return false;
  if (version !== 0) throw new RangeError(`Unsupported SQLite trace schema version: ${version}`);
  return true;
}

/** Runs the versioned migrations once per file, inside one transaction. */
export async function migrate({ db }: { db: SqliteTraceDatabase }): Promise<void> {
  // Per-connection, not stored: two provider instances may open the same file.
  await db.exec({ sql: 'PRAGMA busy_timeout = 5000' });
  if (!(await needsMigration({ db }))) return installActivitySchema({ db });
  await db.transaction({ work: async () => {
    // A different process may have migrated the file while we acquired the write lock.
    if (!(await needsMigration({ db }))) return;
    for (const statement of SCHEMA_V1) await db.exec({ sql: statement });
    // A PRAGMA takes no parameters; the value is this module's own integer constant.
    await db.exec({ sql: `PRAGMA user_version = ${SCHEMA_VERSION}` });
  } });
  await installActivitySchema({ db });
}

// Additive objects also install on existing v1 files. The trigger copies only the already
// capture-filtered first turn, and never overwrites a value supplied by run_started.
async function installActivitySchema({ db }: { db: SqliteTraceDatabase }) {
  await db.exec({ sql: `CREATE TABLE IF NOT EXISTS run_activity (
    app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL, trace_id TEXT NOT NULL,
    event_id TEXT NOT NULL, occurred_at INTEGER, label TEXT, tool_call_id TEXT, card_id TEXT,
    decision TEXT, actor TEXT, policy TEXT, attachment_count INTEGER, wrapper_id TEXT,
    PRIMARY KEY (app, scenario, "commit", trace_id, event_id))` });
  await db.exec({ sql: `CREATE TRIGGER IF NOT EXISTS runs_first_turn AFTER INSERT ON turns
    WHEN NEW.turn_index = 0 BEGIN
      UPDATE runs SET model = COALESCE(NULLIF(model, ''), NEW.model),
        input_text = COALESCE(input_text, NEW.input_text), input_chars = COALESCE(input_chars, NEW.input_chars)
      WHERE app = NEW.app AND scenario = NEW.scenario AND "commit" = NEW."commit" AND trace_id = NEW.trace_id;
    END` });
}
