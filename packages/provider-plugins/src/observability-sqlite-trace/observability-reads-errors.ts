/**
 * @file Errors in groups. An error stored with no facts is grouped by its code and operation. Groups
 * count every retained occurrence in the requested time range.
 */
import { createHash } from 'node:crypto';
import type {
  ErrorGroupRow, ErrorGroupsQuery, ErrorLookup, ErrorLookupQuery, ErrorOccurrenceRow, ErrorOccurrencesQuery, ErrorOrigin,
  ObservabilityRows,
} from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceRow } from './contract.js';
import { errorMessageSql } from './diagnostic-sql.js';
import { errorGroup } from './error-facts.js';
import { traceSpansInSnapshot } from './timings.js';
import { wasExpired } from './expired-errors.js';
import {
  all, equals, limitOf, numberOf, ofVersion, oneOf, page, textOf, within, type Condition, type ReadContext,
} from './observability-read-context.js';

const FACT_COLUMNS = ['group_id', 'grouped_by', 'origin', 'type', 'code', 'file', 'line', 'function_name'];

/** Earlier window recorders saved their operation but left the origin unset. */
function errorOrigin({ tables }: ReadContext): string {
  const inferred = "CASE WHEN e.operation IN ('window.error', 'window.unhandled_rejection') THEN 'window' END";
  return tables.has('error_facts') ? `coalesce(f.origin, ${inferred})` : inferred;
}

function factSql(context: ReadContext): { columns: string; join: string } {
  const present = context.tables.has('error_facts');
  return {
    columns: FACT_COLUMNS.map(column => {
      const stored = present ? `f.${column}` : 'NULL';
      return `${column === 'origin' ? errorOrigin(context) : stored} AS fact_${column}`;
    }).join(', '),
    join: present ? `LEFT JOIN error_facts f ON f.app = e.app AND f.scenario = e.scenario
      AND f."commit" = e."commit" AND f.error_id = e.error_id` : '',
  };
}

/** An error with no stored origin is none of the ones left out, so it stays. */
function notOfOrigin({ excludeOrigins }: ErrorGroupsQuery, context: ReadContext): Condition | undefined {
  if (excludeOrigins === undefined) return undefined;
  // A built-in window operation identifies its own origin when the old recorder left it out.
  const origin = errorOrigin(context);
  return { sql: `${origin} IS NULL OR ${origin} NOT IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(excludeOrigins)] };
}

function selectErrors(context: ReadContext, where: Condition, limit: number): SqliteTraceRow[] {
  const facts = factSql(context);
  // `errors.code` arrived in the same schema version as `resource_samples`; an older file read before
  // a newer store has written to it has neither.
  const code = context.tables.has('resource_samples') ? 'e.code' : 'NULL AS code';
  const version = context.hasLaunches ? '(SELECT app_version FROM launches l WHERE l.launch_id = e.launch_id)' : 'NULL';
  return context.query(`SELECT CAST(e.rowid AS TEXT) AS row_id, e.app, e.scenario, e."commit", e.error_id, e.operation, ${code}, ${errorMessageSql(context.query, 'e')} AS message, e.trace_id, e.occurred_at, ${version} AS app_version, ${facts.columns}
    FROM errors e ${facts.join} WHERE ${where.sql} ORDER BY e.occurred_at DESC, e.rowid DESC LIMIT ?`,
  [...where.params, limit]);
}

/** Lists and counts leave a self-test's rows out. A file written before the mark has none. */
function notSelfTest({ query }: ReadContext): Condition | undefined {
  return query("SELECT 1 FROM pragma_table_info('errors') WHERE name = 'self_test'").length === 0
    ? undefined : { sql: 'e.self_test = 0', params: [] };
}

function errorScope(context: ReadContext, query: ErrorGroupsQuery & { commit?: string }): Condition {
  return all([
    within('e.occurred_at', query, context), ofVersion('e.launch_id', query, context), oneOf(errorOrigin(context), query.origins),
    notOfOrigin(query, context), notSelfTest(context), equals('e."commit"', query.commit),
  ]);
}

type Grouping = Pick<ErrorGroupRow, 'groupId' | 'groupedBy' | 'origin' | 'type' | 'code' | 'location'>;

function locationOf(row: SqliteTraceRow): ErrorGroupRow['location'] {
  const file = textOf(row.fact_file);
  return file === null ? null : { file, line: numberOf(row.fact_line), functionName: textOf(row.fact_function_name) };
}

function storedGrouping(row: SqliteTraceRow): Grouping {
  return {
    groupId: String(row.fact_group_id), groupedBy: row.fact_grouped_by === 'location' ? 'location' : 'operation',
    origin: textOf(row.fact_origin) as ErrorOrigin | null, type: String(row.fact_type),
    code: textOf(row.fact_code), location: locationOf(row),
  };
}

function groupingOf(row: SqliteTraceRow): Grouping {
  if (textOf(row.fact_group_id) !== null) return storedGrouping(row);
  const group = errorGroup({ type: null, code: textOf(row.code), operation: String(row.operation), locations: [] });
  return { ...group, origin: textOf(row.fact_origin) as ErrorOrigin | null };
}

const legacyKey = (context: ReadContext) =>
  `json_array(e.operation, ${context.tables.has('resource_samples') ? 'e.code' : 'NULL'})`;

/** Historical rows still use the public ID derived from their operation and code. Compute that ID
 * once per distinct legacy key, then let SQL merge it with any current rows with the same ID. */
function legacyGroups(context: ReadContext, scope: Condition): [string, string][] {
  const where = all([scope, context.tables.has('error_facts') ? { sql: 'f.group_id IS NULL', params: [] } : undefined]);
  const rows = context.query(`SELECT DISTINCT ${legacyKey(context)} AS key FROM errors e ${factSql(context).join} WHERE ${where.sql}`, where.params);
  return rows.map(row => {
    const key = String(row.key);
    const [operation, code] = JSON.parse(key) as [string, string | null];
    return [key, errorGroup({ type: null, code, operation, locations: [] }).groupId];
  });
}

const TOOL_NAME = `CASE WHEN e.operation IN ('tool.call', 'tool.failure') AND json_valid(e.attributes)
  THEN json_extract(e.attributes, '$."tool.id"') END`;

/** Each message and tool gets its own group within the stored error family. A JSON tuple can
 * distinguish null and empty values without a delimiter in the message. */
function messageKey(context: ReadContext): string {
  const message = errorMessageSql(context.query, 'e');
  const receipt = "('Error ' || e.error_id || ': ')";
  // The report retains the receipt in the original diagnostic. It is not part of the reason two
  // occurrences share, and the group title already opens the occurrences with their own IDs.
  const reason = `CASE WHEN e.operation = 'tool.call' AND instr(${message}, ${receipt}) = 1
    THEN substr(${message}, length(${receipt}) + 1) ELSE ${message} END`;
  return `json_array(${reason}, ${TOOL_NAME})`;
}

function messageGroupId(family: string, key: string): string {
  return `${family}-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

function groupSummaries(context: ReadContext, where: Condition, limit: number): SqliteTraceRow[] {
  const version = context.hasLaunches ? '(SELECT app_version FROM launches l WHERE l.launch_id = e.launch_id)' : 'NULL';
  const known = context.tables.has('error_facts') ? 'f.group_id' : 'NULL';
  const legacy = JSON.stringify(Object.fromEntries(legacyGroups(context, where)));
  return context.query(`WITH legacy AS MATERIALIZED (SELECT key, value FROM json_each(?)),
    matches AS MATERIALIZED (
      SELECT COALESCE(${known}, legacy.value) AS group_key, ${messageKey(context)} AS message_key,
        e.rowid AS id, coalesce(json_extract(CASE WHEN json_valid(e.attributes) THEN e.attributes END, '$."error.last"'), e.occurred_at) AS at,
        coalesce(json_extract(CASE WHEN json_valid(e.attributes) THEN e.attributes END, '$."error.first"'), e.occurred_at) AS first,
        coalesce(json_extract(CASE WHEN json_valid(e.attributes) THEN e.attributes END, '$."error.occurrences"'), 1) AS occurrences, e.trace_id, ${version} AS version
      FROM errors e ${factSql(context).join}
      LEFT JOIN legacy ON ${known} IS NULL AND legacy.key = ${legacyKey(context)}
      WHERE ${where.sql}
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY group_key, message_key ORDER BY at DESC, id DESC) AS rank,
        sum(occurrences) OVER (PARTITION BY group_key, message_key) AS count, min(first) OVER (PARTITION BY group_key, message_key) AS first_at,
        first_value(trace_id) OVER (PARTITION BY group_key, message_key ORDER BY trace_id IS NULL, at DESC, id DESC) AS last_trace
      FROM matches
    ), recent AS MATERIALIZED (
      SELECT * FROM ranked WHERE rank = 1 ORDER BY at DESC, id DESC LIMIT ?
    ), versions AS (
      SELECT matches.group_key, matches.message_key, matches.version, sum(matches.occurrences) AS count, max(matches.at) AS newest
      FROM matches JOIN recent USING (group_key, message_key) GROUP BY matches.group_key, matches.message_key, matches.version
    )
    SELECT recent.at, recent.count, recent.first_at, recent.last_trace, recent.message_key,
      CAST(recent.id AS TEXT) AS row_id, (SELECT json_group_array(json_object('appVersion', version, 'count', count)
      ORDER BY newest DESC, version) FROM versions WHERE versions.group_key = recent.group_key AND versions.message_key = recent.message_key) AS versions
    FROM recent ORDER BY at DESC, id DESC`, [legacy, ...where.params, limit]);
}

function summarizedRow(summary: SqliteTraceRow, newest: SqliteTraceRow): ErrorGroupRow {
  const grouping = groupingOf(newest);
  const key = String(summary.message_key);
  const [message, tool] = JSON.parse(key) as [string | null, unknown];
  return {
    ...grouping, groupId: messageGroupId(grouping.groupId, key),
    message: typeof tool === 'string' && message !== null ? `${tool}: ${message}` : message,
    count: Number(summary.count),
    firstSeenAt: Number(summary.first_at), lastSeenAt: Number(summary.at), lastTraceId: textOf(summary.last_trace),
    versions: JSON.parse(String(summary.versions)) as ErrorGroupRow['versions'],
  };
}

export function readErrorGroups(context: ReadContext, query: ErrorGroupsQuery & { commit?: string }): ObservabilityRows<ErrorGroupRow> {
  const limit = limitOf(query, 50, 500);
  const result = page(groupSummaries(context, errorScope(context, query), limit + 1), limit);
  // Only one message per group is read from the store, even for an error storm.
  const ids = JSON.stringify(result.rows.map(summary => String(summary.row_id)));
  const newest = selectErrors(context, { sql: 'e.rowid IN (SELECT CAST(value AS INTEGER) FROM json_each(?))', params: [ids] }, limit);
  const representatives = new Map(newest.map(row => [row.row_id, row]));
  const rows = result.rows.map(summary => summarizedRow(summary, representatives.get(summary.row_id)!));
  return { rows, truncated: result.truncated };
}

type Evidence = Pick<ErrorOccurrenceRow, 'stack' | 'level' | 'spanId' | 'details' | 'attributes'>;

/** Read one at a time: a stack is large, and only the listed errors need theirs. */
function evidenceOf(context: ReadContext, row: SqliteTraceRow): Evidence {
  // `details` arrived with `resource_samples`, as `code` did.
  const details = context.tables.has('resource_samples') ? 'details' : 'NULL AS details';
  const [stored] = context.query(`SELECT stack, level, span_id, ${details},
    CASE WHEN operation = 'run.failure' AND json_valid(attributes) THEN json_remove(attributes, '$.vendorMessage', '$.stderrTail', '$.nativeEventText', '$.nativeThreadId')
      ELSE attributes END AS attributes FROM errors
    WHERE app = ? AND scenario = ? AND "commit" = ? AND error_id = ?`,
    [String(row.app), String(row.scenario), String(row.commit), String(row.error_id)]);
  return {
    stack: textOf(stored?.stack), level: textOf(stored?.level), spanId: textOf(stored?.span_id),
    details: textOf(stored?.details), attributes: stored?.attributes === '{}' ? null : textOf(stored?.attributes),
  };
}

function occurrenceRow(context: ReadContext, row: SqliteTraceRow): ErrorOccurrenceRow {
  return {
    errorId: String(row.error_id), at: Number(row.occurred_at), operation: String(row.operation),
    message: textOf(row.message), traceId: textOf(row.trace_id), appVersion: textOf(row.app_version),
    code: textOf(row.code) ?? textOf(row.fact_code), ...evidenceOf(context, row),
  };
}

/** Never says an id was not saved: it may still be waiting to be written, or be in another file. */
function missing({ tables, query }: ReadContext, errorId: string): ErrorLookup {
  return { row: null, outcome: tables.has('trace_counters') && wasExpired(query, errorId) ? 'expired' : 'unknown' };
}

/** One saved error by its id, a self-test's included. */
export function readError(context: ReadContext, { errorId }: ErrorLookupQuery): ErrorLookup {
  const [row] = selectErrors(context, { sql: 'e.error_id = ?', params: [errorId] }, 1);
  if (row === undefined) return missing(context, errorId);
  const occurrence = occurrenceRow(context, row);
  // Read the same snapshot and ownership tuple as the incident; a trace id can occur in several releases.
  const tags = { app: String(row.app), scenario: String(row.scenario), commit: String(row.commit) };
  const { traceId } = occurrence;
  const steps = traceId === null ? {} : { steps: traceSpansInSnapshot(context.query, { traceId }, tags) };
  return { row: occurrence, outcome: 'found', ...steps };
}

function inFamily(context: ReadContext, scope: Condition, groupId: string): Condition {
  const keys = legacyGroups(context, scope).filter(([, id]) => id === groupId).map(([key]) => key);
  const legacy = `${legacyKey(context)} IN (SELECT value FROM json_each(?))`;
  if (!context.tables.has('error_facts')) return { sql: legacy, params: [JSON.stringify(keys)] };
  return { sql: `f.group_id = ? OR (f.group_id IS NULL AND ${legacy})`, params: [groupId, JSON.stringify(keys)] };
}

function inGroup(context: ReadContext, scope: Condition, groupId: string): Condition {
  const family = /^(.*)-[a-f0-9]{32}$/.exec(groupId)?.[1];
  // A previously shared group ID still opens all its occurrences.
  if (family === undefined) return inFamily(context, scope, groupId);
  const familyScope = inFamily(context, scope, family);
  const where = all([scope, familyScope]);
  const key = messageKey(context);
  const keys = context.query(`SELECT DISTINCT ${key} AS key FROM errors e ${factSql(context).join} WHERE ${where.sql}`, where.params)
    .map(row => String(row.key)).filter(value => messageGroupId(family, value) === groupId);
  return all([familyScope, { sql: `${key} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(keys)] }]);
}

export function readErrorOccurrences(context: ReadContext, query: ErrorOccurrencesQuery): ObservabilityRows<ErrorOccurrenceRow> {
  const limit = limitOf(query, 20, 100);
  const scope = errorScope(context, query);
  const result = page(selectErrors(context, all([scope, inGroup(context, scope, query.groupId)]), limit + 1), limit);
  return { rows: result.rows.map(row => occurrenceRow(context, row)), truncated: result.truncated };
}
