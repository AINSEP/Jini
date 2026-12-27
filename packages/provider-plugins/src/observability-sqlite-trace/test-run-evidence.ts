import { validTestRunId } from '@jini-ai/core/contracts/observability';
import type { TestEvidenceKind, TestEvidenceRecord, TestRunEvidence, TestRunQuery } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceRow } from './contract.js';
import { limitOf, numberOf, textOf, type ReadContext } from './observability-read-context.js';
import { TIMING_SPAN_NAME, TraceTimingError } from './timings.js';

import { RECORDS } from './record-storage.js';

const DECLARED = `SELECT 'record' AS kind, CAST(id AS TEXT) AS id, coalesce(trace_id, test_run_id) AS trace_id,
  kind AS name, at, duration_ms AS duration, failed FROM ${RECORDS} WHERE test_run_id = ?`;

const TRACE_LIMIT = 500;

interface Source {
  kind: TestEvidenceKind;
  table: string;
  id: string;
  name: string;
  at: string;
  end?: string;
  failed?: string;
}

// Explicit projections keep captured inputs, outputs, stacks and arbitrary attributes out of this read.
const SOURCES: readonly Source[] = [
  { kind: 'span', table: 'spans', id: 'span_id', name: TIMING_SPAN_NAME, at: 'started_at', end: 'ended_at', failed: 'failed' },
  { kind: 'run', table: 'runs', id: 'coalesce(run_id, source.trace_id)', name: 'agent_id', at: 'started_at', end: 'ended_at', failed: "outcome = 'failed'" },
  { kind: 'turn', table: 'turns', id: 'turn_id', name: 'model', at: 'started_at', end: 'ended_at', failed: 'error_code IS NOT NULL' },
  { kind: 'tool', table: 'tool_calls', id: 'tool_call_id', name: 'name', at: 'started_at', end: 'ended_at', failed: 'is_error' },
  { kind: 'error', table: 'errors', id: 'error_id', name: 'operation', at: 'occurred_at', failed: '1' },
  { kind: 'job', table: 'job_runs', id: "job_id || ':' || attempt", name: 'name', at: 'at', failed: "state = 'failed'" },
  { kind: 'retry', table: 'run_retries', id: "run_id || ':' || attempt", name: 'error_code', at: 'at' },
  { kind: 'run_timing', table: 'run_timings', id: 'run_id', name: "'run timing'", at: 'at' },
  { kind: 'resource', table: 'resource_samples', id: 'source.rowid', name: 'role', at: 'ts' },
  { kind: 'crash', table: 'crashes', id: 'crash_id', name: 'role', at: 'occurred_at', failed: '1' },
];

const OWNED = 'source.app = lineage.app AND source.scenario = lineage.scenario AND source."commit" = lineage."commit"';

function lineageSql(): string {
  // UNION de-duplicates an AI run reachable by more than one path and terminates cycles.
  return `WITH RECURSIVE lineage(app, scenario, "commit", trace_id) AS (
    SELECT app, scenario, "commit", trace_id FROM spans WHERE trace_id = ? AND test_run_name = ?
    UNION
    SELECT source.app, source.scenario, source."commit", source.trace_id FROM lineage JOIN runs source
      ON ${OWNED} AND source.parent_trace_id = lineage.trace_id LIMIT ${TRACE_LIMIT + 1}
  )`;
}

function sourceSql({ kind, table, id, name, at, end, failed }: Source): string {
  const duration = end === undefined ? 'NULL' : `max(${end} - ${at}, 0)`;
  return `SELECT '${kind}' AS kind, CAST(${id} AS TEXT) AS id, source.trace_id, ${name} AS name,
    ${at} AS at, ${duration} AS duration, ${failed ?? '0'} AS failed
    FROM lineage JOIN ${table} source ON ${OWNED} AND source.trace_id = lineage.trace_id`;
}

function record(row: SqliteTraceRow): TestEvidenceRecord {
  return {
    kind: String(row.kind) as TestEvidenceKind, id: String(row.id), traceId: String(row.trace_id),
    name: textOf(row.name) ?? '', at: numberOf(row.at), durationMs: numberOf(row.duration), failed: Number(row.failed) === 1,
  };
}

function recordedNames(context: ReadContext, testRunId: string): string[] {
  // Files read before migration cannot contain a named test run.
  if (!context.query("SELECT 1 FROM pragma_table_info('spans') WHERE name = 'test_run_name'").length) return [];
  return context.query('SELECT DISTINCT test_run_name FROM spans WHERE trace_id = ? AND test_run_name IS NOT NULL LIMIT 2', [testRunId])
    .map(row => String(row.test_run_name));
}

export function readTestRun(context: ReadContext, { testRunId, limit }: TestRunQuery): TestRunEvidence {
  if (!validTestRunId(testRunId)) {
    throw new TraceTimingError('sqlite_trace_invalid_timing_query', 'Use the test run’s 32-digit lowercase hex id.');
  }
  const bounded = limitOf({ ...(limit === undefined ? {} : { limit }) }, 1_000, 5_000);
  const names = recordedNames(context, testRunId);
  const [testName] = names;
  // A nameless or ambiguous root cannot establish ownership of the requested trace.
  if (testName === undefined || names.length > 1) return { testRunId, testName: null, records: [], truncated: names.length > 1 };
  const sources = SOURCES.filter(({ table }) => context.tables.has(table)).map(sourceSql);
  const declared = context.tables.has(RECORDS);
  if (declared) sources.push(DECLARED);
  const rows = context.query(`${lineageSql()}, evidence AS (${sources.join(' UNION ALL ')})
    SELECT *, (SELECT count(*) FROM lineage) AS trace_count FROM evidence
    ORDER BY at, trace_id, kind, id LIMIT ?`, [testRunId, testName, ...(declared ? [testRunId] : []), bounded + 1]);
  return {
    testRunId, testName, records: rows.slice(0, bounded).map(record),
    truncated: rows.length > bounded || Number(rows[0]?.trace_count) > TRACE_LIMIT,
  };
}
