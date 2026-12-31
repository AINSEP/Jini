import { createRequire } from 'node:module';
import type { SqliteTraceDatabase } from '../contract.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

export function openTestTraceDatabase(path = ':memory:') {
  const sqlite = new DatabaseSync(path);
  const db: SqliteTraceDatabase = {
    exec: ({ sql }) => { sqlite.exec(sql); },
    run: ({ sql, params = [] }) => Number(sqlite.prepare(sql).run(...params).changes),
    query: ({ sql, params = [] }) => sqlite.prepare(sql).all(...params),
    async transaction({ work }) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await work();
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        if (sqlite.isTransaction) sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => { if (sqlite.isOpen) sqlite.close(); },
  };
  return { db, sqlite, [Symbol.dispose]: () => { db.close({}); } };
}

/** The v1 on-disk format, pinned so a migration test cannot silently test the new schema against itself. */
export const V1_SCHEMA = `
CREATE TABLE runs (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL, trace_id TEXT NOT NULL,
  run_id TEXT, agent_id TEXT, provider TEXT, model TEXT, session_id TEXT, started_at INTEGER, ended_at INTEGER,
  outcome TEXT, error_message TEXT, error_code TEXT, input_chars INTEGER, input_text TEXT, tags TEXT NOT NULL DEFAULT '[]',
  parent_trace_id TEXT, parent_span_id TEXT, turns INTEGER, tool_calls INTEGER, tool_errors INTEGER,
  input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL, PRIMARY KEY (app, scenario, "commit", trace_id));
CREATE TABLE turns (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  trace_id TEXT NOT NULL, turn_id TEXT NOT NULL, turn_index INTEGER, started_at INTEGER, ended_at INTEGER, model TEXT,
  input_chars INTEGER, input_text TEXT, output_chars INTEGER, output_text TEXT, reasoning_chars INTEGER,
  reasoning_text TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
  reasoning_tokens INTEGER, cost_usd REAL, cost_source TEXT, ttft_ms INTEGER, stop_reason TEXT, error_message TEXT,
  error_code TEXT, tool_call_count INTEGER, PRIMARY KEY (app, scenario, "commit", trace_id, turn_id));
CREATE TABLE tool_calls (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  trace_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, turn_id TEXT NOT NULL, name TEXT NOT NULL,
  input_chars INTEGER, input_text TEXT, output_chars INTEGER, output_text TEXT, is_error INTEGER NOT NULL DEFAULT 0,
  error_class TEXT, failure_stage TEXT, started_at INTEGER NOT NULL, ended_at INTEGER,
  PRIMARY KEY (app, scenario, "commit", trace_id, tool_call_id));
CREATE TABLE spans (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  span_id TEXT NOT NULL, trace_id TEXT, parent_span_id TEXT, kind TEXT NOT NULL, name TEXT NOT NULL,
  started_at INTEGER NOT NULL, ended_at INTEGER, outcome TEXT, failed INTEGER NOT NULL DEFAULT 0,
  attributes TEXT NOT NULL DEFAULT '{}', error_type TEXT, error_message TEXT,
  PRIMARY KEY (app, scenario, "commit", span_id));
CREATE TABLE errors (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  error_id TEXT NOT NULL, operation TEXT NOT NULL, label TEXT, level TEXT, trace_id TEXT, span_id TEXT,
  message TEXT NOT NULL, stack TEXT, attributes TEXT NOT NULL DEFAULT '{}', occurred_at INTEGER NOT NULL,
  PRIMARY KEY (app, scenario, "commit", error_id));
PRAGMA user_version = 1;`;
