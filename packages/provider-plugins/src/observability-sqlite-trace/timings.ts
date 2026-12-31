/**
 * @file Duration reports over one trace file: percentiles per kind and name, and the slowest spans
 * with what ran under them. Both reads open the file read-only and let SQLite do the ranking, so a
 * large file is never loaded into the process. Every read covers one time window: the 24 hours
 * before `until` (or now) unless `since` says otherwise; `since: 0` reads everything.
 *
 * A process that also writes the file must read it through the writer's SQLite library (`open`).
 * Two libraries do not share their lock bookkeeping, so one closing the file drops the other's
 * locks and the file can be corrupted.
 */
import { recordedOutcome } from '@jini-ai/core/contracts/observability-module';
import { protectEvidenceSnapshot } from './withheld-evidence-reads.js';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import {
  requestDatabaseWork,
  type FailureFacts, type OperationAttributes, type SlowTrace, type TimedTraceSpan, type TraceLaunch, type TraceLaunches,
  type TraceLaunchesQuery, type TraceLaunchFilter, type TraceSpans, type TraceSpansQuery,
  type TraceTimingExample, type TraceTimingExampleQuery, type TraceTimingFilter, type TraceTimingRow,
  type TraceTimingSort, type TraceTimingsQuery, type TraceTimingsReader, type TraceTimingsReport,
} from '@jini-ai/core/contracts/observability';
import type { SqliteTraceRow, SqliteTraceTags, SqlValue } from './contract.js';
import { aiSettlement, failureKey, readFailureFacts, SETTLED_WORK } from './failure-facts.js';
import { launchStatus, probeProcess, type ProcessProbe } from './launch-status.js';
import { SAME_TAGS } from './scope.js';
import { checkTraceSchema } from './node-database.js';

const DEFAULT_GROUPS = 50;
const MAX_GROUPS = 500;
const DEFAULT_SLOWEST = 10;
const MAX_SLOWEST = 100;
const MAX_CHILDREN = 200;
const DEFAULT_TRACE_SPANS = 200;
const MAX_TRACE_SPANS = 1_000;
const DEFAULT_LAUNCHES = 50;
const MAX_LAUNCHES = 500;
const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The most rows one percentile report ranks; older rows in the window are left out. */
const MAX_SAMPLES = 200_000;
/** Bound index reads before a selective route or version filter can scan the whole file. */
const MAX_SOURCE_ROWS = 50_000;
const TIMING_TABLES = ['spans', 'tool_calls', 'turns', 'runs'] as const;
type TimingTable = typeof TIMING_TABLES[number] | 'job_runs';

/** One read-only connection. `better-sqlite3` and `node:sqlite` connections both fit as they are. */
export interface TraceReadConnection {
  exec(sql: string): unknown;
  prepare(sql: string): { all(...params: SqlValue[]): readonly unknown[]; get(): unknown };
  close(): unknown;
}

export type OpenTraceReadConnection = (required: { path: string }) => TraceReadConnection;

export interface TraceTimingSource {
  path: string;
  /** Opens the file read-only; each read closes what it opened. Give the writer's library when this
   * process also writes the file. The default is `node:sqlite`. */
  open?: OpenTraceReadConnection | undefined;
  /** Awaited before each read, e.g. a writer's flush so what is queued is included. */
  beforeRead?: (() => Promise<unknown>) | undefined;
  /** Epoch milliseconds, for the default window. */
  now?: () => number;
  maxSamples?: number;
  /** How a launch's process is looked up. */
  processProbe?: ProcessProbe;
}

export class TraceTimingError extends Error {
  constructor(readonly code: 'sqlite_trace_file_not_found' | 'sqlite_trace_not_a_trace_file' | 'sqlite_trace_invalid_timing_query', message: string) {
    super(message);
    this.name = 'TraceTimingError';
  }
}

// A sort is interpolated into SQL, so only these fixed column names ever reach it.
const SORT_COLUMNS: ReadonlyMap<TraceTimingSort, string> = new Map<TraceTimingSort, string>([
  ['count', 'total_count'], ['failed', 'failed_count'], ['p50', 'p50'], ['p90', 'p90'], ['p95', 'p95'],
  ['p99', 'p99'], ['max', 'max_ms'], ['total', 'total_ms'], ['lastSeen', 'last_seen'],
]);

const ATTRIBUTES = `CASE WHEN json_valid(attributes) THEN attributes ELSE '{}' END`;
// A request's stored name holds the raw path, which would make one group per id. Group by the route.
// Every query is stored under one name, so group them by operation and table instead.
const SPAN_FAILED = `CASE WHEN kind IN ('http.request','http.outbound')
  AND outcome GLOB '[45][0-9][0-9]' THEN 1 ELSE failed END`;

export const TIMING_SPAN_NAME = `CASE WHEN kind = 'http.request' THEN
    coalesce(json_extract(${ATTRIBUTES}, '$."http.method"') || ' ', '') || coalesce(json_extract(${ATTRIBUTES}, '$."http.route"'), '(unmatched)')
  WHEN kind = 'db.query' THEN coalesce(nullif(trim(coalesce(json_extract(${ATTRIBUTES}, '$."db.operation"'), '') || ' '
    || coalesce(json_extract(${ATTRIBUTES}, '$."db.table"'), '')), ''), name)
  ELSE name END`;

// The window goes into each branch, so the time index is used whether or not SQLite pushes a filter down.
const IN_WINDOW = 'started_at BETWEEN (SELECT since FROM bounds) AND (SELECT until FROM bounds)';

interface FileShape {
  hasJobs: boolean; hasAbandoned: boolean; hasLaunches: boolean; hasAiDiagnostics: boolean;
  indexedStarts: ReadonlySet<string>;
}

function boundedCandidates({ indexedStarts, hasJobs }: FileShape, only: string) {
  const tables: readonly TimingTable[] = hasJobs ? [...TIMING_TABLES, 'job_runs'] : TIMING_TABLES;
  const scan = (table: TimingTable) => {
    // Old trace files lack some time indexes. Walking rowids avoids a full sort on those files.
    // Apply the release filter before the scan limit so unrelated releases cannot fill the sample.
    const window = indexedStarts.has(table + '_by_started')
      ? `WHERE ${IN_WINDOW}${only} ORDER BY started_at DESC, rowid DESC` : `WHERE 1${only} ORDER BY rowid DESC`;
    return `scan_${table}(id) AS (SELECT rowid FROM ${table} ${window} LIMIT ${MAX_SOURCE_ROWS + 1})`;
  };
  return {
    definitions: tables.map(scan).join(', ') + ', ',
    contains: (table: TimingTable) => ` AND rowid IN (SELECT id FROM scan_${table})`,
    cut: tables.map(table => `(SELECT count(*) > ${MAX_SOURCE_ROWS} FROM scan_${table})`).join(' OR '),
  };
}

/** The `launches` rows a version or architecture filter picks. */
export function launchConditions({ appVersion, arch, computerFamily }: TraceLaunchFilter): { sql: string[]; params: SqlValue[] } {
  const used = Object.entries({ 'app_version = ?': appVersion, 'arch = ?': arch,
    'instr(computer_model, ?) = 1': computerFamily })
    .filter((entry): entry is [string, string] => Boolean(entry[1]));
  return { sql: used.map(([sql]) => sql), params: used.map(([, value]) => value) };
}

/** A CTE naming the picked launches, and the condition that keeps their rows. A file that never
 * recorded a launch has nothing a filter can match. */
function launchFilter(filter: TraceLaunchFilter, { hasLaunches }: FileShape): { cte: string; only: string; params: SqlValue[] } {
  const { sql, params } = launchConditions(filter);
  if (!sql.length) return { cte: '', only: '', params: [] };
  if (!hasLaunches) return { cte: '', only: ' AND 0', params: [] };
  return {
    cte: `picked(id) AS (SELECT launch_id FROM launches WHERE ${sql.join(' AND ')}), `,
    only: ' AND launch_id IN (SELECT id FROM picked)', params,
  };
}

function timingReleaseFilter(query: TraceTimingsQuery & { commit?: string }, shape: FileShape) {
  const launches = launchFilter(query, shape);
  if (query.commit === undefined) return launches;
  // Bind the commit once, for all of the timing sources and their candidate scans.
  return {
    cte: launches.cte + 'picked_commit(value) AS (VALUES (?)), ',
    only: launches.only + ' AND "commit" = (SELECT value FROM picked_commit)',
    params: [...launches.params, query.commit],
  };
}

/** Every finished, timed piece of work in the window. A budget row marks a cut, not work, so it has no
 * duration. Binds the window's two ends first, then the launch filter's values. */
function samples({ hasJobs, hasAbandoned, hasLaunches, hasAiDiagnostics }: FileShape, launches: { cte: string; only: string },
  candidates?: ReturnType<typeof boundedCandidates>,
): string {
  const finished = `${IN_WINDOW} AND ended_at IS NOT NULL${launches.only}`;
  const selected = (table: TimingTable) => finished + (candidates?.contains(table) ?? '');
  const launch = hasLaunches ? 'launch_id' : 'NULL';
  const diagnostic = hasAiDiagnostics ? "nullif(diagnostic_message, ''), " : '';
  const modelReason = `coalesce(${diagnostic}nullif(error_code, ''), NULL)`;
  const toolReason = `coalesce(${diagnostic}failure_stage, error_class)`;
  // A folded span stands for `calls` calls that spent `spent` milliseconds in all.
  const repeated = (path: string, single: string) => `coalesce(json_extract(${ATTRIBUTES}, '$."${path}"'), ${single})`;
  const elapsed = 'max(ended_at - started_at, 0)';
  const jobs = hasJobs ? `UNION ALL SELECT 'job', name, started_at, ${elapsed}, state = 'failed', state, '{}',
      trace_id, nullif(error_code, ''), ${launch}, ended_at, app, scenario, "commit", 'job_runs:' || rowid, 1, ${elapsed}
      FROM job_runs WHERE ${selected('job_runs')} AND state NOT IN ('queued', 'running')` : '';
  return `bounds(since, until) AS (VALUES (?, ?)), ${launches.cte}${candidates?.definitions ?? ''}samples(kind, name, started_at, duration, failed, outcome, attributes, trace_id, reason, launch_id, settled_at, app, scenario, "commit", sample_id, calls, spent) AS (
    SELECT kind, ${TIMING_SPAN_NAME}, started_at, ${elapsed}, ${SPAN_FAILED}, outcome, attributes, trace_id,
      coalesce(nullif(error_message, ''), nullif(error_type, ''), CASE WHEN kind = 'http.outbound' THEN
        coalesce(nullif(outcome, 'failed'), json_extract(${ATTRIBUTES}, '$."error.type"')) END), ${launch}, started_at, app, scenario, "commit", 'spans:' || span_id,
      ${repeated('repeat.count', '1')}, ${repeated('repeat.total_ms', elapsed)}
      FROM spans WHERE ${selected('spans')} AND kind <> 'budget'
    UNION ALL SELECT 'tool_call', name, started_at, max(ended_at - started_at, 0), is_error, NULL, '{}', trace_id, ${toolReason}, ${launch}, started_at, app, scenario, "commit", 'tool_calls:' || tool_call_id, 1, ${elapsed}
      FROM tool_calls WHERE ${selected('tool_calls')}${hasAbandoned ? ' AND abandoned = 0' : ''}
    UNION ALL SELECT 'turn', coalesce(nullif(model, ''), 'model'), started_at, max(ended_at - started_at, 0),
      error_code IS NOT NULL OR error_message IS NOT NULL, stop_reason, '{}', trace_id, ${modelReason}, ${launch}, started_at, app, scenario, "commit", 'turns:' || turn_id, 1, ${elapsed} FROM turns WHERE ${selected('turns')}
    UNION ALL SELECT 'run', coalesce(nullif(agent_id, ''), nullif(model, ''), 'run'), started_at, max(ended_at - started_at, 0),
      coalesce(outcome = 'failed', 0), outcome, '{}', trace_id, ${modelReason}, ${launch}, ${aiSettlement}, app, scenario, "commit", 'runs:' || trace_id, 1, ${elapsed} FROM runs WHERE ${selected('runs')}
    ${jobs}
  )`;
}

export function boundedLimit({ limit, fallback, max }: { limit: number | undefined; fallback: number; max: number }): number {
  if (limit === undefined) return fallback;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > max) {
    throw new TraceTimingError('sqlite_trace_invalid_timing_query', `Trace timing limit must be a whole number from 1 to ${max}, got ${limit}.`);
  }
  return limit;
}

function epoch({ value, name }: { value: number | undefined; name: 'since' | 'until' }): number | undefined {
  if (value === undefined || Number.isFinite(value)) return value;
  throw new TraceTimingError('sqlite_trace_invalid_timing_query', `Trace timing ${name} must be epoch milliseconds.`);
}

/** The inclusive start and end of the rows a read covers. */
export function windowOf({ since, until }: TraceTimingFilter, now: () => number = Date.now): [number, number] {
  const start = epoch({ value: since, name: 'since' });
  const end = epoch({ value: until, name: 'until' });
  return [start ?? (end ?? now()) - DEFAULT_WINDOW_MS, end ?? Number.MAX_SAFE_INTEGER];
}

/** Conditions over `kind` and `name`, shared by both reads. */
function conditions({ kinds, nameContains }: TraceTimingFilter): { sql: string; params: SqlValue[] } {
  const entries: ReadonlyArray<readonly [string, SqlValue | undefined]> = [
    ['kind IN (SELECT value FROM json_each(?))', kinds?.length ? JSON.stringify(kinds) : undefined],
    ['instr(name, ?) > 0', nameContains || undefined],
  ];
  const used = entries.filter((entry): entry is readonly [string, SqlValue] => entry[1] !== undefined);
  return { sql: used.length ? `WHERE ${used.map(([sql]) => sql).join(' AND ')}` : '', params: used.map(([, value]) => value) };
}

export type Query = (sql: string, params?: readonly SqlValue[]) => SqliteTraceRow[];

const openWithNodeSqlite: OpenTraceReadConnection = ({ path }) => {
  // Loaded here so that importing the reader's other functions does not load the SQLite module.
  const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
  return new Database(path, { readOnly: true });
};

/** Runs `work` on one read snapshot, so a writing app cannot change the data between its queries. */
export async function withTraceFile<T>(
  { path, open = openWithNodeSqlite, beforeRead }: TraceTimingSource, work: (query: Query, shape: FileShape) => T | Promise<T>,
): Promise<T> {
  await beforeRead?.();
  if (!existsSync(path)) throw new TraceTimingError('sqlite_trace_file_not_found', `Trace file not found: ${basename(path)}`);
  const sqlite = open({ path });
  try {
    sqlite.exec('PRAGMA busy_timeout = 5000; PRAGMA temp_store = FILE; BEGIN');
    checkTraceSchema(sqlite);
    const query: Query = (sql, params = []) => sqlite.prepare(sql).all(...params) as SqliteTraceRow[];
    const columns = query(`SELECT name FROM pragma_table_info('tool_calls')`).map(row => row.name);
    if (!columns.length) throw new TraceTimingError('sqlite_trace_not_a_trace_file', `File holds no trace tables: ${basename(path)}`);
    const hasJobs = query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'job_runs'").length > 0;
    const hasLaunches = query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'launches'").length > 0;
    const indexedStarts = new Set(query("SELECT name FROM sqlite_schema WHERE type = 'index' AND name GLOB '*_by_started'")
      .map(row => String(row.name)));
    return await work(protectEvidenceSnapshot(query), { indexedStarts, hasJobs, hasAbandoned: columns.includes('abandoned'), hasLaunches, hasAiDiagnostics: columns.includes('diagnostic_message') });
  } finally {
    sqlite.close();
  }
}

/** Nearest rank over calls, not rows: a folded row counts as its `calls` at their mean duration. */
const percentile = (share: number) => `min(CASE WHEN position * 100 >= total * ${share} THEN typical END)`;

// Keep the same newest rows in the counts, percentiles and failure reasons, including tied starts.
const SAMPLE_ORDER = 'started_at DESC, app, scenario, "commit", trace_id, sample_id';

function timingRow(row: SqliteTraceRow, sampled: boolean): TraceTimingRow {
  return {
    kind: String(row.kind), name: String(row.name), ...(sampled ? { sampled: true } : {}), count: Number(row.total_count), failed: Number(row.failed_count),
    p50Ms: Number(row.p50), p90Ms: Number(row.p90), p95Ms: Number(row.p95), p99Ms: Number(row.p99),
    maxMs: Number(row.max_ms), totalMs: Number(row.total_ms), lastSeenAt: Number(row.last_seen),
  };
}

const invalidQuery = (message: string) => new TraceTimingError('sqlite_trace_invalid_timing_query', message);

function minimumCount(query: TraceTimingsQuery): number {
  const minCount = query.minCount ?? 1;
  if (Number.isSafeInteger(minCount) && minCount >= 1) return minCount;
  throw invalidQuery('Trace timing minimum count must be a positive integer.');
}

function sortColumn(query: TraceTimingsQuery): string {
  const column = SORT_COLUMNS.get(query.sort ?? 'p95');
  if (column !== undefined) return column;
  throw invalidQuery(`Trace timing sort must be one of ${[...SORT_COLUMNS.keys()].join(', ')}.`);
}

function timingGroups(active: boolean, sort: string) {
  if (!active) return { newest: '', join: '', order: `${sort} DESC, kind, name`, age: '' };
  return {
    newest: `newest AS (SELECT kind, name, failed, max(settled_at) AS settled
      FROM eligible WHERE ${SETTLED_WORK} GROUP BY kind, name),`,
    join: 'JOIN newest USING (kind, name) WHERE newest.failed = 1',
    order: 'active_at DESC, kind, name',
    age: ', newest.settled AS active_at',
  };
}

/**
 * Count, failures and nearest-rank percentiles per kind and name, largest first by `sort`
 * (default `p95`). Rows still running are left out. `truncated` is set when `limit` cut groups off
 * or the window held more rows than one report ranks (the newest are kept).
 * @complexity O(n log n) in SQLite over the window's rows; at most `limit` rows reach the process.
 */
export function readTraceTimings(source: TraceTimingSource, query: TraceTimingsQuery = {}): Promise<TraceTimingsReport> {
  return withTraceFile(source, (run, shape) => timingReportInSnapshot(run, shape, query, source));
}

export function timingReportInSnapshot(
  run: Query, shape: FileShape, query: TraceTimingsQuery & { commit?: string },
  { now, maxSamples: requestedSamples }: Pick<TraceTimingSource, 'now' | 'maxSamples'>,
  { includeFailures = true }: { includeFailures?: boolean } = {},
): TraceTimingsReport {
  const maxSamples = Math.min(requestedSamples ?? MAX_SAMPLES, MAX_SAMPLES);
  const limit = boundedLimit({ limit: query.limit, fallback: DEFAULT_GROUPS, max: MAX_GROUPS });
  const minCount = minimumCount(query);
  const groups = timingGroups(query.activeFailures === true, sortColumn(query));
  const where = conditions(query);
  const window = windowOf(query, now);
  const launches = timingReleaseFilter(query, shape);
  const candidates = boundedCandidates(shape, launches.only);
  const common = samples(shape, launches, candidates);
  const found = run(`WITH ${common}, eligible AS (SELECT * FROM samples ${where.sql}),
  ${groups.newest} recent AS (
    SELECT * FROM eligible ORDER BY ${SAMPLE_ORDER} LIMIT ?
  ), ranked AS (
    SELECT kind, name, started_at, duration, failed, calls, spent, typical,
      sum(calls) OVER (PARTITION BY kind, name ORDER BY typical) AS position,
      sum(calls) OVER (PARTITION BY kind, name) AS total
    FROM (SELECT *, CASE WHEN calls = 1 THEN duration ELSE CAST(round(spent * 1.0 / calls) AS INTEGER) END AS typical
      FROM recent ORDER BY ${SAMPLE_ORDER} LIMIT ?)
  ), grouped AS (
    SELECT kind, name, sum(calls) AS total_count, sum(failed * calls) AS failed_count,
      ${percentile(50)} AS p50, ${percentile(90)} AS p90, ${percentile(95)} AS p95, ${percentile(99)} AS p99,
      max(duration) AS max_ms, sum(spent) AS total_ms, max(started_at) AS last_seen
    FROM ranked GROUP BY kind, name HAVING sum(calls) >= ?
  ), groups AS (
    SELECT grouped.*${groups.age} FROM grouped ${groups.join} ORDER BY ${groups.order} LIMIT ?
  )
  SELECT sampled, ${candidates.cut} AS scan_cut, groups.* FROM (SELECT count(*) AS sampled FROM recent)
  LEFT JOIN groups ON 1 ORDER BY ${groups.order}`,
  [...window, ...launches.params, ...where.params, maxSamples + 1, maxSamples, minCount, limit + 1]);
  const selected = found.slice(0, limit).filter(row => Number(row.failed_count) > 0)
    .map(row => [String(row.kind), String(row.name)] as const);
  const failures = includeFailures && selected.length > 0 ? readFailureFacts({
    query: run, hasLaunches: shape.hasLaunches, window, decisions: 'settled', groups: selected,
    params: [...window, ...launches.params, ...where.params, maxSamples],
    seen: `${common}, settled AS (SELECT * FROM samples ${where.sql}),
      seen AS (SELECT *, started_at AS at FROM settled ORDER BY ${SAMPLE_ORDER} LIMIT ?)`,
  }) : undefined;
  const sampled = Number(found[0]?.sampled) > maxSamples || Number(found[0]?.scan_cut) === 1;
  return {
    // A window with no group still answers one row, which carries only the sample count.
    rows: found.filter(row => row.kind !== null).slice(0, limit).map(row => withFailure(timingRow(row, sampled), failures)),
    truncated: found.length > limit || sampled,
  };
}

function withFailure(row: TraceTimingRow, failures: ReadonlyMap<string, FailureFacts> | undefined): TraceTimingRow {
  const failure = failures?.get(failureKey(row.kind, row.name));
  return failure === undefined ? row : { ...row, failure };
}

const SPAN_COLUMNS = `app, scenario, "commit", trace_id, span_id, parent_span_id, kind, ${TIMING_SPAN_NAME} AS name, started_at,
  CASE WHEN ended_at IS NULL THEN NULL ELSE max(ended_at - started_at, 0) END AS duration, ${SPAN_FAILED} AS failed, outcome, attributes`;

function timedSpan(row: SqliteTraceRow): TimedTraceSpan {
  const reason = typeof row.reason === 'string' && row.reason !== '' ? { reason: row.reason } : {};
  const input = typeof row.input === 'string' && row.input !== '' ? { input: row.input } : {};
  return {
    ...recordedOutcome({ outcome: row.outcome, failed: Number(row.failed) === 1, missing: row.duration === null }),
    outcome: text(row.outcome),
    ...reason, ...input, spanId: String(row.span_id), parentSpanId: row.parent_span_id === null ? null : String(row.parent_span_id),
    kind: String(row.kind), name: String(row.name), startedAt: Number(row.started_at),
    durationMs: row.duration === null ? null : Number(row.duration), failed: Number(row.failed) === 1,
    ...requestDatabaseWork(attributesOf(row.attributes)),
    ...repeatCounts(attributesOf(row.attributes)),
  };
}

/** Everything under one span. UNION visits each id once, so a broken parent link cannot loop. */
function descendants(query: Query, root: SqliteTraceRow): SqliteTraceRow[] {
  const tags = [root.app, root.scenario, root.commit] as SqlValue[];
  const same = 'app = ? AND scenario = ? AND "commit" = ? AND trace_id IS ?';
  const scope = [...tags, root.trace_id as SqlValue];
  return query(`WITH RECURSIVE tree(id) AS (
      VALUES (?) UNION SELECT span_id FROM spans JOIN tree ON parent_span_id = tree.id WHERE ${same}
    )
    SELECT ${SPAN_COLUMNS} FROM spans WHERE ${same} AND span_id IN (SELECT id FROM tree) AND span_id <> ?
    ORDER BY started_at, span_id LIMIT ?`,
  [root.span_id as SqlValue, ...scope, ...scope, root.span_id as SqlValue, MAX_CHILDREN + 1]);
}

/**
 * The slowest finished spans, slowest first, each with the spans under it.
 * @complexity O(n log limit) in SQLite over the window, then one indexed tree walk per returned span.
 */
export async function readSlowestTraces(source: TraceTimingSource, filter: TraceTimingFilter = {}): Promise<readonly SlowTrace[]> {
  const limit = boundedLimit({ limit: filter.limit, fallback: DEFAULT_SLOWEST, max: MAX_SLOWEST });
  const where = conditions(filter);
  const window = windowOf(filter, source.now);
  return withTraceFile(source, (query, shape) => {
    const launches = launchFilter(filter, shape);
    const picked = launches.cte ? `WITH ${launches.cte.slice(0, -2)} ` : '';
    return query(`${picked}SELECT * FROM (SELECT ${SPAN_COLUMNS} FROM spans
          WHERE started_at BETWEEN ? AND ? AND ended_at IS NOT NULL AND kind <> 'budget'${launches.only})
        ${where.sql} ORDER BY duration DESC, started_at, span_id LIMIT ?`,
    [...launches.params, ...window, ...where.params, limit]).map(root => slowTrace(query, root));
  });
}

function slowTrace(query: Query, root: SqliteTraceRow): SlowTrace {
  const children = descendants(query, root);
  return {
    traceId: root.trace_id === null ? null : String(root.trace_id), span: timedSpan(root),
    children: children.slice(0, MAX_CHILDREN).map(timedSpan), childrenTruncated: children.length > MAX_CHILDREN,
  };
}

function repeatCounts(attributes: OperationAttributes): Pick<TimedTraceSpan, 'dbRepeatedShapes' | 'dbMaxQueriesPerShape'> {
  const shapes = attributes['db.repeated_query_shape_count'];
  const max = attributes['db.max_query_shape_count'];
  // Older rows have neither attribute.
  if (typeof shapes !== 'number' || typeof max !== 'number') return {};
  return { dbRepeatedShapes: shapes, dbMaxQueriesPerShape: max };
}

function attributesOf(text: unknown): OperationAttributes {
  try {
    const parsed = JSON.parse(String(text)) as Record<string, unknown> | null;
    return Object.fromEntries(Object.entries(parsed ?? {})
      .filter((entry): entry is [string, string | number] => ['string', 'number'].includes(typeof entry[1])));
  } catch { return {}; } // A damaged row still has its times.
}

function example(row: SqliteTraceRow): TraceTimingExample {
  return {
    ...recordedOutcome({ outcome: row.outcome, failed: Number(row.failed) === 1 }),
    at: Number(row.started_at), durationMs: Number(row.duration), outcome: row.outcome === null ? null : String(row.outcome),
    failed: Number(row.failed) === 1, attributes: attributesOf(row.attributes),
    traceId: row.trace_id === null ? null : String(row.trace_id),
  };
}

/**
 * The slowest finished occurrences behind one report row, slowest first.
 * @complexity O(n log limit) in SQLite over the window's rows.
 */
export async function readTraceTimingExamples(
  source: TraceTimingSource, query: TraceTimingExampleQuery,
): Promise<readonly TraceTimingExample[]> {
  const limit = boundedLimit({ limit: query.limit, fallback: DEFAULT_SLOWEST, max: MAX_SLOWEST });
  const window = windowOf(query, source.now);
  return withTraceFile(source, (run, shape) => {
    const launches = launchFilter(query, shape);
    return run(`WITH ${samples(shape, launches)}
      SELECT * FROM samples WHERE kind = ? AND name = ? ORDER BY duration DESC, started_at LIMIT ?`,
    [...window, ...launches.params, query.kind, query.name, limit]).map(example);
  });
}

const MAX_INPUT_CHARS = 2_000;
/** What a failed call was given, cut to a length a screen can hold. */
const FAILED_INPUT_SQL = `CASE WHEN NOT is_error THEN NULL WHEN length(input_text) > ${MAX_INPUT_CHARS}
  THEN substr(input_text, 1, ${MAX_INPUT_CHARS}) || '…' ELSE input_text END`;

/** The AI trace keeps its own steps; project them alongside instrumentation under the same ID. */
function aiStepSql({ hasDiagnostics, scope, inputs }: { hasDiagnostics: boolean; scope: string; inputs: boolean }): string {
  const input = inputs ? FAILED_INPUT_SQL : 'NULL';
  const diagnostic = hasDiagnostics ? "nullif(diagnostic_message, ''), " : '';
  return `
    UNION ALL SELECT 'turns:' || rowid, NULL, 'turn', coalesce(nullif(model, ''), 'model'), started_at,
      CASE WHEN ended_at IS NOT NULL THEN max(ended_at - started_at, 0) END,
      error_code IS NOT NULL OR error_message IS NOT NULL, stop_reason, '{}', coalesce(${diagnostic}error_code, NULL), NULL
      FROM turns WHERE trace_id = ?${scope}
    UNION ALL SELECT 'tool_calls:' || rowid, 'turns:' || (SELECT t.rowid FROM turns t
      WHERE t.app = tool_calls.app AND t.scenario = tool_calls.scenario AND t."commit" = tool_calls."commit"
        AND t.trace_id = tool_calls.trace_id AND t.turn_id = tool_calls.turn_id), 'tool_call', name, started_at,
      CASE WHEN ended_at IS NOT NULL THEN max(ended_at - started_at, 0) END, is_error, NULL, '{}',
      CASE WHEN is_error THEN coalesce(${diagnostic}failure_stage, error_class) END, ${input}
      FROM tool_calls WHERE trace_id = ?${scope}`;
}

export function traceSpansInSnapshot(run: Query, query: TraceSpansQuery, tags?: SqliteTraceTags,
  { inputs = false }: { inputs?: boolean } = {}): TraceSpans {
  const limit = boundedLimit({ limit: query.limit, fallback: DEFAULT_TRACE_SPANS, max: MAX_TRACE_SPANS });
  const scope = tags === undefined ? '' : ` AND ${SAME_TAGS}`;
  const params = tags === undefined ? [] : [tags.app, tags.scenario, tags.commit];
  const stopped = 'CASE WHEN ended_at IS NOT NULL THEN max(ended_at - started_at, 0) END';
  // Older snapshots have no diagnostic columns. Never fall back to captured model or tool output.
  const hasDiagnostics = run("SELECT 1 FROM pragma_table_info('tool_calls') WHERE name = 'diagnostic_message'").length > 0;
  const aiSteps = aiStepSql({ hasDiagnostics, scope, inputs });
  const scopedTrace = [query.traceId, ...params];
  const steps = `SELECT span_id, parent_span_id, kind, ${TIMING_SPAN_NAME} AS name, started_at,
      ${stopped} AS duration, ${SPAN_FAILED} AS failed, outcome, attributes, NULL AS reason, NULL AS input FROM spans WHERE trace_id = ?${scope}
    ${aiSteps}`;
  const args = [...scopedTrace, ...scopedTrace, ...scopedTrace];
  const order = 'ORDER BY started_at, span_id LIMIT ?';
  const rows = run(`${steps} ${order}`, [...args, limit + 1]);
  const result = { spans: rows.slice(0, limit).map(timedSpan), truncated: rows.length > limit };
  if (!query.includeFailedCalls || !result.truncated) return result;
  const failed = run(`SELECT * FROM (${steps}) WHERE kind = 'tool_call' AND failed ${order}`, [...args, limit]);
  return { ...result, failedCalls: failed.map(timedSpan) };
}

/**
 * The spans of one trace, oldest first. A trace id is exact, so no time window applies.
 * @complexity O(k log k) for the trace's k spans, by the trace-id index.
 */
export async function readTraceSpans(source: TraceTimingSource, query: TraceSpansQuery): Promise<TraceSpans> {
  return withTraceFile(source, run => traceSpansInSnapshot(run, query, undefined, { inputs: true }));
}

const text = (value: unknown) => (value === null ? null : String(value));

function launchRecord(row: SqliteTraceRow): Omit<TraceLaunch, 'status'> & { pid: number } {
  return {
    launchId: String(row.launch_id), app: String(row.app), scenario: String(row.scenario), commit: String(row.commit),
    pid: Number(row.pid), appVersion: text(row.app_version), os: String(row.os), osVersion: String(row.os_version),
    arch: String(row.arch), cpuModel: text(row.cpu_model), computerModel: text(row.computer_model),
    memoryBytes: Number(row.memory_bytes), nodeVersion: String(row.node_version),
    electronVersion: text(row.electron_version), startedAt: Number(row.started_at), lastSeenAt: Number(row.last_seen_at),
    stoppedAt: row.stopped_at === null ? null : Number(row.stopped_at),
  };
}

/**
 * The process starts recorded in the file that were alive in the window, newest first, each with how
 * it ended. A file written before launches were recorded has none.
 * @complexity O(n log limit) in SQLite over the launch rows, then one process lookup per returned
 * launch that has no clean stop.
 */
export async function readTraceLaunches(
  source: TraceTimingSource, query: TraceLaunchesQuery = {},
): Promise<TraceLaunches> {
  const { now = Date.now, processProbe = probeProcess } = source;
  const limit = boundedLimit({ limit: query.limit, fallback: DEFAULT_LAUNCHES, max: MAX_LAUNCHES });
  const [since, until] = windowOf(query, now);
  const picked = launchConditions(query);
  const where = ['started_at <= ?', 'coalesce(stopped_at, last_seen_at) >= ?', ...picked.sql].join(' AND ');
  const rows = await withTraceFile(source, (run, { hasLaunches }) => (hasLaunches
    ? run(`SELECT * FROM launches WHERE ${where} ORDER BY started_at DESC, launch_id LIMIT ?`,
      [until, since, ...picked.params, limit + 1])
    : []));
  const launches = await Promise.all(rows.slice(0, limit).map(launchRecord).map(async ({ pid, ...launch }) => (
    { ...launch, status: await launchStatus({ ...launch, pid }, { now: now(), probe: processProbe }) })));
  return { launches, truncated: rows.length > limit };
}

/** The reads bound to one file, for a host to hand to the timing tools. */
export function createTraceTimingsReader(source: TraceTimingSource): Required<TraceTimingsReader> {
  return {
    readTraceSpans: query => readTraceSpans(source, query),
    readLaunches: query => readTraceLaunches(source, query),
    readTimings: query => readTraceTimings(source, query),
    readSlowest: filter => readSlowestTraces(source, filter),
    readExamples: query => readTraceTimingExamples(source, query),
  };
}
