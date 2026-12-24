/** @file Why the runs of one name failed, when they last did and whether they still do. One query for
 * timing groups, AI totals and job totals, which differ only in the rows they look at. */
import type { FailureFacts, FailureReason } from '@jini-ai/core/contracts/observability';
import type { SqliteTraceRow, SqlValue } from './contract.js';
import type { Query } from './timings.js';

const MAX_REASONS = 3;
const MAX_TEXT = 1_000;
const MAX_STACK = 2_000;
/** Outcomes that say neither that a name works nor that it fails. */
const UNSETTLED = `('cancelled', 'canceled', 'interrupted')`;
/** Kinds whose trace is the failed work itself, so an error recorded in it says why it failed. */
const OWN_TRACE = `('http.request', 'run', 'job')`;

// AI runs may overlap; only a completed success or failure can supersede another.
export const aiSettlement = "CASE WHEN outcome IN ('succeeded', 'failed') THEN ended_at END";

export const failureKey = (kind: string, name: string): string => JSON.stringify([kind, name]);

function sql(seen: string, hasLaunches: boolean): string {
  const version = hasLaunches ? '(SELECT app_version FROM launches l WHERE l.launch_id = w.launch_id)' : 'NULL';
  return `WITH ${seen},
    trace_errors(trace_id, message, stack, at) AS (
      SELECT trace_id, message, stack, max(occurred_at) FROM errors
      WHERE trace_id IN (SELECT trace_id FROM seen WHERE failed) GROUP BY trace_id),
    newest(kind, name, still, at) AS (
      SELECT kind, name, failed, max(settled_at) FROM seen
      WHERE settled_at IS NOT NULL AND (failed OR coalesce(outcome, '') NOT IN ${UNSETTLED}) GROUP BY kind, name),
    why AS (
      SELECT s.kind, s.name, s.at, s.launch_id, substr(coalesce(s.reason, e.message), 1, ${MAX_TEXT}) AS reason,
        substr(e.stack, 1, ${MAX_STACK}) AS stack
      FROM seen s LEFT JOIN trace_errors e ON e.trace_id = s.trace_id AND s.kind IN ${OWN_TRACE} WHERE s.failed)
    SELECT w.kind, w.name, w.reason, w.stack, count(*) AS times, max(w.at) AS last_at, ${version} AS app_version, n.still
    FROM why w JOIN newest n ON n.kind = w.kind AND n.name = w.name
    GROUP BY w.kind, w.name, w.reason ORDER BY times DESC, last_at DESC`;
}

function reasonOf(row: SqliteTraceRow): FailureReason {
  const stack = row.stack === null ? {} : { stack: String(row.stack) };
  return { text: String(row.reason), count: Number(row.times), lastAt: Number(row.last_at), ...stack };
}

function factsOf(rows: readonly SqliteTraceRow[]): FailureFacts {
  const latest = rows.reduce((newest, row) => (Number(row.last_at) > Number(newest.last_at) ? row : newest));
  return {
    lastFailedAt: Number(latest.last_at), stillFailing: Number(latest.still) === 1,
    ...(latest.app_version === null ? {} : { appVersion: String(latest.app_version) }),
    reasons: rows.filter(row => row.reason !== null).slice(0, MAX_REASONS).map(reasonOf),
  };
}

/**
 * The failures per `failureKey`. `seen` is a list of common table expressions, without `WITH`, that
 * ends in `seen(kind, name, at, failed, outcome, reason, trace_id, launch_id, settled_at)`: every run to judge.
 * @complexity O(n log n) in SQLite over `seen`.
 */
export function readFailureFacts({ query, seen, params, hasLaunches }: {
  query: Query; seen: string; params: readonly SqlValue[]; hasLaunches: boolean;
}): ReadonlyMap<string, FailureFacts> {
  const groups = new Map<string, SqliteTraceRow[]>();
  for (const row of query(sql(seen, hasLaunches), params)) {
    const key = failureKey(String(row.kind), String(row.name));
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return new Map([...groups].map(([key, rows]) => [key, factsOf(rows)]));
}
