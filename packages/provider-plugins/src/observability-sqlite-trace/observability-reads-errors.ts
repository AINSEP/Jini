/**
 * @file Errors in groups. An error stored with no facts is grouped by its code and operation. Groups
 * are built from at most `scanLimit` of the newest errors in the range.
 */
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

function factSql({ tables }: ReadContext): { columns: string; join: string } {
  const present = tables.has('error_facts');
  return {
    columns: FACT_COLUMNS.map(column => `${present ? `f.${column}` : 'NULL'} AS fact_${column}`).join(', '),
    join: present ? `LEFT JOIN error_facts f ON f.app = e.app AND f.scenario = e.scenario
      AND f."commit" = e."commit" AND f.error_id = e.error_id` : '',
  };
}

function ofOrigin({ origins }: ErrorGroupsQuery, { tables }: ReadContext): Condition | undefined {
  if (origins === undefined) return undefined;
  return tables.has('error_facts') ? oneOf('f.origin', origins) : { sql: '0', params: [] };
}

/** An error with no stored origin is none of the ones left out, so it stays. */
function notOfOrigin({ excludeOrigins }: ErrorGroupsQuery, { tables }: ReadContext): Condition | undefined {
  if (excludeOrigins === undefined || !tables.has('error_facts')) return undefined;
  return { sql: 'f.origin IS NULL OR f.origin NOT IN (SELECT value FROM json_each(?))', params: [JSON.stringify(excludeOrigins)] };
}

function selectErrors(context: ReadContext, where: Condition, limit: number): SqliteTraceRow[] {
  const facts = factSql(context);
  // `errors.code` arrived in the same schema version as `resource_samples`; an older file read before
  // a newer store has written to it has neither.
  const code = context.tables.has('resource_samples') ? 'e.code' : 'NULL AS code';
  const version = context.hasLaunches ? '(SELECT app_version FROM launches l WHERE l.launch_id = e.launch_id)' : 'NULL';
  return context.query(`SELECT e.app, e.scenario, e."commit", e.error_id, e.operation, ${code}, ${errorMessageSql(context.query, 'e')} AS message, e.trace_id, e.occurred_at, ${version} AS app_version, ${facts.columns}
    FROM errors e ${facts.join} WHERE ${where.sql} ORDER BY e.occurred_at DESC LIMIT ?`,
  [...where.params, limit]);
}

/** Lists and counts leave a self-test's rows out. A file written before the mark has none. */
function notSelfTest({ query }: ReadContext): Condition | undefined {
  return query("SELECT 1 FROM pragma_table_info('errors') WHERE name = 'self_test'").length === 0
    ? undefined : { sql: 'e.self_test = 0', params: [] };
}

function errorsNewestFirst(context: ReadContext, query: ErrorGroupsQuery & { commit?: string }): SqliteTraceRow[] {
  return selectErrors(context, all([
    within('e.occurred_at', query, context), ofVersion('e.launch_id', query, context), ofOrigin(query, context),
    notOfOrigin(query, context), notSelfTest(context), equals('e."commit"', query.commit),
  ]), context.scanLimit + 1);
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
  return { ...group, origin: null };
}

interface Group {
  readonly grouping: Grouping;
  /** The newest error of the group, which the rows arrive with first. */
  readonly newest: SqliteTraceRow;
  count: number;
  firstSeenAt: number;
  lastTraceId: string | null;
  readonly versions: Map<string | null, number>;
}

function addTo(groups: Map<string, Group>, row: SqliteTraceRow): void {
  const grouping = groupingOf(row);
  const group = groups.get(grouping.groupId)
    ?? { grouping, newest: row, count: 0, firstSeenAt: 0, lastTraceId: null, versions: new Map() };
  const version = textOf(row.app_version);
  group.count += 1;
  group.firstSeenAt = Number(row.occurred_at);
  group.lastTraceId ??= textOf(row.trace_id);
  group.versions.set(version, (group.versions.get(version) ?? 0) + 1);
  groups.set(grouping.groupId, group);
}

function groupRow({ grouping, newest, versions, ...counts }: Group): ErrorGroupRow {
  return {
    ...grouping, ...counts,
    message: textOf(newest.message),
    lastSeenAt: Number(newest.occurred_at),
    versions: [...versions].map(([appVersion, count]) => ({ appVersion, count })),
  };
}

export function readErrorGroups(context: ReadContext, query: ErrorGroupsQuery & { commit?: string }): ObservabilityRows<ErrorGroupRow> {
  const limit = limitOf(query, 50, 500);
  const errors = errorsNewestFirst(context, query);
  const groups = new Map<string, Group>();
  for (const row of errors.slice(0, context.scanLimit)) addTo(groups, row);
  // Insertion order is newest first, by each group's newest error.
  const result = page([...groups.values()].map(groupRow), limit);
  return { rows: result.rows, truncated: result.truncated || errors.length > context.scanLimit };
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

/** The newest errors of one group. A group is worked out from each row, so this filters after reading. */
export function readErrorOccurrences(context: ReadContext, query: ErrorOccurrencesQuery): ObservabilityRows<ErrorOccurrenceRow> {
  const limit = limitOf(query, 20, 100);
  const errors = errorsNewestFirst(context, query);
  const result = page(errors.slice(0, context.scanLimit).filter(row => groupingOf(row).groupId === query.groupId), limit);
  return {
    rows: result.rows.map(row => occurrenceRow(context, row)),
    truncated: result.truncated || errors.length > context.scanLimit,
  };
}
