import type { SqliteTraceDatabase, SqliteTraceRow, SqliteTraceTags, SqlValue } from './contract.js';

export type TraceTimelineSelector =
  | { readonly incidentId: string; readonly runId?: never; readonly traceId?: never }
  | { readonly runId: string; readonly incidentId?: never; readonly traceId?: never }
  | { readonly traceId: string; readonly incidentId?: never; readonly runId?: never };

type TraceQuery = Pick<SqliteTraceDatabase, 'query'>;
type TagFilter = Partial<SqliteTraceTags>;

const EVENTS = {
  run_activity: { table: 'run_activity', time: 'occurred_at', id: 'event_id', order: 4 },
  turn: { table: 'turns', time: 'started_at', id: 'turn_id', order: 0 },
  tool_call: { table: 'tool_calls', time: 'started_at', id: 'tool_call_id', order: 1 },
  span: { table: 'spans', time: 'started_at', id: 'span_id', order: 2 },
  error: { table: 'errors', time: 'occurred_at', id: 'error_id', order: 3 },
} as const;

type EventKind = keyof typeof EVENTS;
const EVENT_KINDS = Object.keys(EVENTS) as EventKind[];
// Activity always belongs to a run. Legacy read-only v1 files predate this additive table.
const TRACE_TABLES = ['runs', ...EVENT_KINDS.filter(kind => kind !== 'run_activity').map(kind => EVENTS[kind].table)];

export type TraceTimelineEvent = SqliteTraceRow & { readonly kind: EventKind };

export interface TraceTimeline {
  readonly traces: readonly string[];
  readonly run: readonly SqliteTraceRow[];
  readonly events: readonly TraceTimelineEvent[];
  readonly notice?: string;
}

const SAME_TAGS = 'app = ? AND scenario = ? AND "commit" = ?';

function scopeFilter({ app, scenario, commit }: TagFilter) {
  const tags = { app, scenario, '"commit"': commit };
  const bindings = Object.entries(tags).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return {
    sql: bindings.map(([column]) => ` AND ${column} = ?`).join(''),
    params: bindings.map(([, value]) => value),
  };
}

function findMatches({ db, by, filter }: { db: TraceQuery; by: TraceTimelineSelector; filter: TagFilter }) {
  const scope = scopeFilter(filter);
  if (by.incidentId !== undefined) {
    return db.query({ sql: `SELECT * FROM errors WHERE error_id = ?${scope.sql}`, params: [by.incidentId, ...scope.params] });
  }
  if (by.runId !== undefined) {
    return db.query({
      sql: `SELECT * FROM runs WHERE run_id = ?${scope.sql} ORDER BY started_at IS NULL, started_at, trace_id`,
      params: [by.runId, ...scope.params],
    });
  }
  // The observability port can record a trace even when there is no AI sink or run row.
  const select = TRACE_TABLES.map(table => `SELECT app, scenario, "commit", trace_id FROM ${table} WHERE trace_id = ?${scope.sql}`);
  select.push(`SELECT app, scenario, "commit", parent_trace_id AS trace_id FROM runs WHERE parent_trace_id = ?${scope.sql}`);
  return db.query({ sql: select.join(' UNION '), params: select.flatMap(() => [by.traceId, ...scope.params]) });
}

function sameScope(a: SqliteTraceRow, b: SqliteTraceRow): boolean {
  return a.app === b.app && a.scenario === b.scenario && a.commit === b.commit;
}

async function traceChain({ db, traceId, tags }: { db: TraceQuery; traceId: string; tags: readonly SqlValue[] }): Promise<string[]> {
  // UNION visits each id once, including when a broken parent link forms a cycle.
  const rows = await db.query({
    sql: `WITH RECURSIVE linked(trace_id) AS (
      VALUES (?)
      UNION
      SELECT CASE WHEN runs.trace_id = linked.trace_id THEN runs.parent_trace_id ELSE runs.trace_id END
      FROM linked JOIN runs ON runs.trace_id = linked.trace_id OR runs.parent_trace_id = linked.trace_id
      WHERE runs.parent_trace_id IS NOT NULL AND ${SAME_TAGS}
    ) SELECT trace_id FROM linked ORDER BY trace_id`,
    params: [traceId, ...tags],
  });
  return rows.map(row => row.trace_id as string);
}

function asEvent(row: SqliteTraceRow, kind: EventKind): TraceTimelineEvent {
  return kind === 'span' ? { ...row, span_kind: row.kind, kind } : { ...row, kind };
}

function compareIds(a: unknown, b: unknown): number {
  const left = String(a);
  const right = String(b);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareEvents(a: TraceTimelineEvent, b: TraceTimelineEvent): number {
  const left = EVENTS[a.kind];
  const right = EVENTS[b.kind];
  const timeA = Number(a[left.time] ?? Infinity);
  const timeB = Number(b[right.time] ?? Infinity);
  if (timeA !== timeB) return timeA - timeB;
  return left.order - right.order || compareIds(a[left.id], b[right.id]) || compareIds(a.trace_id, b.trace_id);
}

/** Preserve the machine outcome alongside a human summary of failed attempts. */
function describeRun(row: SqliteTraceRow): SqliteTraceRow {
  const count = Number(row.tool_errors);
  if (row.outcome !== 'succeeded' || !(count > 0)) return row;
  return { ...row, outcome_label: `Finished with ${count} tool error${count === 1 ? '' : 's'}.` };
}

async function readChain({ db, match, matches }: { db: TraceQuery; match: SqliteTraceRow; matches: readonly SqliteTraceRow[] }): Promise<TraceTimeline> {
  const tags = [match.app, match.scenario, match.commit] as string[];
  const traces = await traceChain({ db, traceId: match.trace_id as string, tags });
  const linked = new Set(traces);
  if (matches.some(row => !linked.has(row.trace_id as string))) {
    return { traces: [], run: [], events: [], notice: 'The run ID matches disconnected traces. Use a trace or incident ID.' };
  }
  // Bind the id list as one value so long resume chains cannot hit SQLite's placeholder limit.
  const where = `WHERE ${SAME_TAGS} AND trace_id IN (SELECT value FROM json_each(?))`;
  const params = [...tags, JSON.stringify(traces)];
  const run = await db.query({ sql: `SELECT * FROM runs ${where} ORDER BY started_at IS NULL, started_at, trace_id`, params });
  const events: TraceTimelineEvent[] = [];
  const activity = await db.query({ sql: "SELECT name FROM sqlite_master WHERE type='table' AND name='run_activity'" });
  for (const kind of EVENT_KINDS) {
    if (kind === 'run_activity' && !activity.length) continue;
    const rows = await db.query({ sql: `SELECT * FROM ${EVENTS[kind].table} ${where}`, params });
    for (const row of rows) events.push(asEvent(row, kind));
  }
  return { traces, run: run.map(describeRun), events: events.sort(compareEvents) };
}

/** Reads one conversation using only the database's query port. Tags narrow the lookup and scope every resumed segment. */
export async function readTraceTimeline({ db, by }: { readonly db: TraceQuery; readonly by: TraceTimelineSelector }, filter: TagFilter = {}): Promise<TraceTimeline> {
  const matches = await findMatches({ db, by, filter });
  const [match] = matches;
  if (match === undefined) {
    return { traces: [], run: [], events: [], notice: 'No matching incident, run, or trace was found.' };
  }
  if (!matches.every(row => sameScope(row, match))) {
    return { traces: [], run: [], events: [], notice: 'The ID matches multiple tag sets. Narrow the lookup by app, scenario, or commit.' };
  }
  if (match.trace_id === null) {
    return { traces: [], run: [], events: [asEvent(match, 'error')], notice: 'This incident was recorded outside a traced run.' };
  }
  return readChain({ db, match, matches });
}
