/**
 * @file Duration reports over one trace file: percentiles per kind and name, and the slowest spans
 * with what ran under them. Both reads open the file read-only and let SQLite do the ranking, so a
 * large file is never loaded into the process.
 */
import { existsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type {
  OperationAttributes, SlowTrace, TimedTraceSpan, TraceTimingExample, TraceTimingExampleQuery, TraceTimingFilter, TraceTimingRow, TraceTimingSort, TraceTimingsQuery,
  TraceTimingsReader, TraceTimingsReport,
} from '@jini-ai/core/contracts/observability';
import type { SqliteTraceRow, SqlValue } from './contract.js';
import { checkTraceSchema } from './node-database.js';

const DEFAULT_GROUPS = 50;
const MAX_GROUPS = 500;
const DEFAULT_SLOWEST = 10;
const MAX_SLOWEST = 100;
const MAX_CHILDREN = 200;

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
const SPAN_NAME = `CASE WHEN kind = 'http.request' THEN
    coalesce(json_extract(${ATTRIBUTES}, '$."http.method"') || ' ', '') || coalesce(json_extract(${ATTRIBUTES}, '$."http.route"'), '(unmatched)')
  ELSE name END`;

/** Every finished, timed piece of work. A budget row marks a cut, not work, so it has no duration. */
function samples({ hasAbandoned }: { hasAbandoned: boolean }): string {
  const finished = 'started_at IS NOT NULL AND ended_at IS NOT NULL';
  return `samples(kind, name, started_at, duration, failed, outcome, attributes, trace_id) AS (
    SELECT kind, ${SPAN_NAME}, started_at, max(ended_at - started_at, 0), failed, outcome, attributes, trace_id
      FROM spans WHERE ${finished} AND kind <> 'budget'
    UNION ALL SELECT 'tool_call', name, started_at, max(ended_at - started_at, 0), is_error, NULL, '{}', trace_id
      FROM tool_calls WHERE ${finished}${hasAbandoned ? ' AND abandoned = 0' : ''}
    UNION ALL SELECT 'turn', coalesce(nullif(model, ''), 'model'), started_at, max(ended_at - started_at, 0),
      error_code IS NOT NULL OR error_message IS NOT NULL, stop_reason, '{}', trace_id FROM turns WHERE ${finished}
    UNION ALL SELECT 'run', coalesce(nullif(agent_id, ''), nullif(model, ''), 'run'), started_at, max(ended_at - started_at, 0),
      coalesce(outcome = 'failed', 0), outcome, '{}', trace_id FROM runs WHERE ${finished}
  )`;
}

function boundedLimit({ limit, fallback, max }: { limit: number | undefined; fallback: number; max: number }): number {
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

/** Conditions over `kind`, `name` and `started_at`, shared by both reads. */
function conditions({ since, until, kinds, nameContains }: TraceTimingFilter): { sql: string; params: SqlValue[] } {
  const entries: ReadonlyArray<readonly [string, SqlValue | undefined]> = [
    ['started_at >= ?', epoch({ value: since, name: 'since' })],
    ['started_at <= ?', epoch({ value: until, name: 'until' })],
    ['kind IN (SELECT value FROM json_each(?))', kinds?.length ? JSON.stringify(kinds) : undefined],
    ['instr(name, ?) > 0', nameContains || undefined],
  ];
  const used = entries.filter((entry): entry is readonly [string, SqlValue] => entry[1] !== undefined);
  return { sql: used.length ? `WHERE ${used.map(([sql]) => sql).join(' AND ')}` : '', params: used.map(([, value]) => value) };
}

type Query = (sql: string, params?: readonly SqlValue[]) => SqliteTraceRow[];

/** Runs `work` on one read snapshot, so a writing app cannot change the data between its queries. */
async function withTraceFile<T>(path: string, work: (query: Query, shape: { hasAbandoned: boolean }) => T): Promise<T> {
  if (!existsSync(path)) throw new TraceTimingError('sqlite_trace_file_not_found', `Trace file not found: ${path}`);
  // Loaded here so that importing the reader's other functions does not load the SQLite module.
  const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
  const sqlite: DatabaseSync = new Database(path, { readOnly: true });
  try {
    sqlite.exec('PRAGMA busy_timeout = 5000; PRAGMA temp_store = FILE; BEGIN');
    checkTraceSchema(sqlite);
    const query: Query = (sql, params = []) => sqlite.prepare(sql).all(...params);
    const columns = query(`SELECT name FROM pragma_table_info('tool_calls')`).map(row => row.name);
    if (!columns.length) throw new TraceTimingError('sqlite_trace_not_a_trace_file', `File holds no trace tables: ${path}`);
    return work(query, { hasAbandoned: columns.includes('abandoned') });
  } finally {
    sqlite.close();
  }
}

const percentile = (share: number) => `min(CASE WHEN position * 100 >= total * ${share} THEN duration END)`;

function timingRow(row: SqliteTraceRow): TraceTimingRow {
  return {
    kind: String(row.kind), name: String(row.name), count: Number(row.total_count), failed: Number(row.failed_count),
    p50Ms: Number(row.p50), p90Ms: Number(row.p90), p95Ms: Number(row.p95), p99Ms: Number(row.p99),
    maxMs: Number(row.max_ms), totalMs: Number(row.total_ms), lastSeenAt: Number(row.last_seen),
  };
}

/**
 * Count, failures and nearest-rank percentiles per kind and name, largest first by `sort`
 * (default `p95`). Rows still running are left out.
 * @complexity O(n log n) in SQLite over the matching rows; at most `limit` rows reach the process.
 */
export async function readTraceTimings({ path }: { path: string }, query: TraceTimingsQuery = {}): Promise<TraceTimingsReport> {
  const limit = boundedLimit({ limit: query.limit, fallback: DEFAULT_GROUPS, max: MAX_GROUPS });
  const sort = SORT_COLUMNS.get(query.sort ?? 'p95');
  if (sort === undefined) {
    throw new TraceTimingError('sqlite_trace_invalid_timing_query', `Trace timing sort must be one of ${[...SORT_COLUMNS.keys()].join(', ')}.`);
  }
  const where = conditions(query);
  const rows = await withTraceFile(path, (run, shape) => run(`WITH ${samples(shape)}, ranked AS (
      SELECT kind, name, started_at, duration, failed,
        row_number() OVER (PARTITION BY kind, name ORDER BY duration) AS position,
        count(*) OVER (PARTITION BY kind, name) AS total
      FROM samples ${where.sql}
    )
    SELECT kind, name, count(*) AS total_count, sum(failed) AS failed_count,
      ${percentile(50)} AS p50, ${percentile(90)} AS p90, ${percentile(95)} AS p95, ${percentile(99)} AS p99,
      max(duration) AS max_ms, sum(duration) AS total_ms, max(started_at) AS last_seen
    FROM ranked GROUP BY kind, name ORDER BY ${sort} DESC, kind, name LIMIT ?`, [...where.params, limit + 1]));
  return { rows: rows.slice(0, limit).map(timingRow), truncated: rows.length > limit };
}

const SPAN_COLUMNS = `app, scenario, "commit", trace_id, span_id, parent_span_id, kind, ${SPAN_NAME} AS name, started_at,
  CASE WHEN ended_at IS NULL THEN NULL ELSE max(ended_at - started_at, 0) END AS duration, failed`;

function timedSpan(row: SqliteTraceRow): TimedTraceSpan {
  return {
    spanId: String(row.span_id), parentSpanId: row.parent_span_id === null ? null : String(row.parent_span_id),
    kind: String(row.kind), name: String(row.name), startedAt: Number(row.started_at),
    durationMs: row.duration === null ? null : Number(row.duration), failed: Number(row.failed) === 1,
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
 * @complexity O(n log limit) in SQLite, then one indexed tree walk per returned span.
 */
export async function readSlowestTraces({ path }: { path: string }, filter: TraceTimingFilter = {}): Promise<readonly SlowTrace[]> {
  const limit = boundedLimit({ limit: filter.limit, fallback: DEFAULT_SLOWEST, max: MAX_SLOWEST });
  const where = conditions(filter);
  return withTraceFile(path, query => query(`SELECT * FROM (SELECT ${SPAN_COLUMNS} FROM spans WHERE ended_at IS NOT NULL AND kind <> 'budget')
      ${where.sql} ORDER BY duration DESC, started_at, span_id LIMIT ?`, [...where.params, limit]).map(root => {
    const children = descendants(query, root);
    return {
      traceId: root.trace_id === null ? null : String(root.trace_id), span: timedSpan(root),
      children: children.slice(0, MAX_CHILDREN).map(timedSpan), childrenTruncated: children.length > MAX_CHILDREN,
    };
  }));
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
    at: Number(row.started_at), durationMs: Number(row.duration), outcome: row.outcome === null ? null : String(row.outcome),
    failed: Number(row.failed) === 1, attributes: attributesOf(row.attributes),
    traceId: row.trace_id === null ? null : String(row.trace_id),
  };
}

/**
 * The slowest finished occurrences behind one report row, slowest first.
 * @complexity O(n log limit) in SQLite over the matching rows.
 */
export async function readTraceTimingExamples({ path }: { path: string }, query: TraceTimingExampleQuery): Promise<readonly TraceTimingExample[]> {
  const limit = boundedLimit({ limit: query.limit, fallback: DEFAULT_SLOWEST, max: MAX_SLOWEST });
  const where = conditions({ kinds: [query.kind], ...(query.since === undefined ? {} : { since: query.since }),
    ...(query.until === undefined ? {} : { until: query.until }) });
  return withTraceFile(path, (run, shape) => run(`WITH ${samples(shape)}
    SELECT * FROM samples ${where.sql} AND name = ? ORDER BY duration DESC, started_at LIMIT ?`,
  [...where.params, query.name, limit]).map(example));
}

/** The reads bound to one file, for a host to hand to the timing tools. */
export function createTraceTimingsReader({ path }: { path: string }): TraceTimingsReader {
  return {
    readTimings: query => readTraceTimings({ path }, query),
    readSlowest: filter => readSlowestTraces({ path }, filter),
    readExamples: query => readTraceTimingExamples({ path }, query),
  };
}
