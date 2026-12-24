/** @file Why the runs of one name failed, when they last did and whether they still do. One query for
 * timing groups, AI totals and job totals, which differ only in the rows they look at. */
import type { FailureFacts, FailureReason } from '@jini-ai/core/contracts/observability';
import type { SqliteTraceRow, SqlValue } from './contract.js';
import { errorMessageSql } from './diagnostic-sql.js';
import type { Query } from './timings.js';

const MAX_REASONS = 3;
const MAX_TEXT = 1_000;
const MAX_STACK = 2_000;
/** Outcomes that say neither that a name works nor that it fails. */
const UNSETTLED = "('cancelled', 'canceled', 'interrupted')";
export const SETTLED_WORK = `settled_at IS NOT NULL AND (failed OR coalesce(outcome, '') NOT IN ${UNSETTLED})`;
/** Kinds whose trace is the failed work itself, so an error recorded in it says why it failed. */
const OWN_TRACE = `('http.request', 'run', 'job')`;

// AI runs may overlap; only a completed success or failure can supersede another.
export const aiSettlement = "CASE WHEN outcome IN ('succeeded', 'failed') THEN ended_at END";

export const failureKey = (kind: string, name: string): string => JSON.stringify([kind, name]);

const MAX_LINKED_ERRORS = 256;

function evidenceJoin(query: Query, hasLaunches: boolean): string {
  const columns = query("SELECT name FROM pragma_table_info('errors')");
  const has = (name: string) => columns.some(column => column.name === name);
  const sameLaunch = hasLaunches && has('launch_id') ? 'AND candidate.launch_id IS s.launch_id' : '';
  const realError = has('self_test') ? 'AND candidate.self_test = 0' : '';
  const indexed = query("SELECT 1 FROM sqlite_schema WHERE name = 'errors_by_owned_trace'").length > 0;
  // An older read-only file may have neither the owner nor time index. In that case probe its
  // latest rowids first so it stays readable without a scan or a migration.
  const source = indexed ? 'errors' : `(SELECT rowid, * FROM errors ORDER BY rowid DESC LIMIT ${MAX_LINKED_ERRORS})`;
  return `LEFT JOIN errors e ON e.rowid = (
    SELECT candidate.rowid FROM (
      SELECT rowid, * FROM ${source}
      WHERE s.kind IN ${OWN_TRACE} AND trace_id = s.trace_id
        AND app = s.app AND scenario = s.scenario AND "commit" = s."commit"
        AND occurred_at BETWEEN ? AND ?
      ORDER BY occurred_at DESC, rowid DESC LIMIT ${MAX_LINKED_ERRORS}
    ) candidate WHERE 1 ${sameLaunch} ${realError} LIMIT 1)`;
}

function sql(seen: string, hasLaunches: boolean, evidence: string, decisions: 'seen' | 'settled', errorMessage: string, limited: boolean): string {
  const version = hasLaunches ? '(SELECT app_version FROM launches l WHERE l.launch_id = w.launch_id)' : 'NULL';
  const scope = limited ? `AND (kind, name) IN (
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))` : '';
  return `WITH ${seen},
    failures AS (SELECT * FROM seen WHERE failed ${scope}),
    newest(kind, name, still, at) AS (
      SELECT kind, name, failed, max(settled_at) FROM ${decisions}
      WHERE ${SETTLED_WORK}
        AND (kind, name) IN (SELECT kind, name FROM failures)
      GROUP BY kind, name),
    why AS (
      SELECT s.kind, s.name, s.at, s.launch_id, substr(coalesce(s.reason, ${errorMessage}), 1, ${MAX_TEXT}) AS reason,
        substr(e.stack, 1, ${MAX_STACK}) AS stack
      FROM failures s ${evidence}),
    counts AS (
      SELECT w.kind, w.name, w.reason, w.stack, count(*) AS times, max(w.at) AS last_at, ${version} AS app_version, n.still
      FROM why w JOIN newest n ON n.kind = w.kind AND n.name = w.name
      GROUP BY w.kind, w.name, w.reason),
    ranked AS (
      SELECT *, row_number() OVER (PARTITION BY kind, name ORDER BY reason IS NULL, times DESC, last_at DESC, reason) AS frequency,
        row_number() OVER (PARTITION BY kind, name ORDER BY last_at DESC, reason) AS recency
      FROM counts)
    SELECT kind, name, reason, stack, times, last_at, app_version, still FROM ranked
    WHERE (reason IS NOT NULL AND frequency <= ${MAX_REASONS}) OR recency = 1 ORDER BY frequency`;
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
 * ends in `seen(kind, name, at, failed, outcome, reason, trace_id, launch_id, settled_at, app, scenario, "commit")`: every run to judge.
 * @complexity O(n log n) in SQLite over `seen`.
 */
export function readFailureFacts({ query, seen, params, hasLaunches, window, decisions = 'seen', groups: selected }: {
  query: Query; seen: string; params: readonly SqlValue[]; hasLaunches: boolean; window: readonly [number, number]; decisions?: 'seen' | 'settled';
  groups?: readonly (readonly [string, string])[];
}): ReadonlyMap<string, FailureFacts> {
  const groups = new Map<string, SqliteTraceRow[]>();
  const statement = sql(seen, hasLaunches, evidenceJoin(query, hasLaunches), decisions, errorMessageSql(query, 'e'), selected !== undefined);
  const bound = selected === undefined ? params : [...params, JSON.stringify(selected)];
  for (const row of query(statement, [...bound, ...window])) {
    const key = failureKey(String(row.kind), String(row.name));
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return new Map([...groups].map(([key, rows]) => [key, factsOf(rows)]));
}
