import type { SqliteTraceDatabase, SqliteTraceRow, SqliteTraceTags, SqlValue } from './contract.js';

export type TraceTimelineSelector =
  | { readonly incidentId: string; readonly runId?: never; readonly traceId?: never }
  | { readonly runId: string; readonly incidentId?: never; readonly traceId?: never }
  | { readonly traceId: string; readonly incidentId?: never; readonly runId?: never };

type TraceQuery = Pick<SqliteTraceDatabase, 'query'>;
type TagFilter = Partial<SqliteTraceTags>;

const EVENTS = {
  turn: { table: 'turns', time: 'started_at', id: 'turn_id', order: 0 },
  tool_call: { table: 'tool_calls', time: 'started_at', id: 'tool_call_id', order: 1 },
  span: { table: 'spans', time: 'started_at', id: 'span_id', order: 2 },
  error: { table: 'errors', time: 'occurred_at', id: 'error_id', order: 3 },
} as const;

type EventKind = keyof typeof EVENTS;
const EVENT_KINDS = Object.keys(EVENTS) as EventKind[];
const TRACE_TABLES = ['runs', ...Object.values(EVENTS).map(event => event.table)];

export type TraceTimelineEvent = SqliteTraceRow & { readonly kind: EventKind };

export interface TraceTimeline {
  readonly traces: readonly string[];
  readonly run: readonly SqliteTraceRow[];
  readonly events: readonly TraceTimelineEvent[];
  readonly notice?: string;
}

/** One run's memory evidence: the RSS/heap samples, tool payload sizes, budget cuts and guard rows. */
export interface TraceMemoryView {
  readonly traces: readonly string[];
  readonly run: readonly SqliteTraceRow[];
  readonly turns: readonly SqliteTraceRow[];
  readonly samples: readonly SqliteTraceRow[];
  readonly toolCalls: readonly SqliteTraceRow[];
  readonly budgets: readonly SqliteTraceRow[];
  readonly errors: readonly SqliteTraceRow[];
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

// Tool execution can be an independent HTTP request. Only an explicit agent.run.id from a
// scoped tool or agent observation can associate it with a run. Never connect two existing
// run chains or guess from timestamps. Attribute strings of 512 characters may be truncated.
const TRACE_LINKS = `
  scoped_runs AS (
    SELECT trace_id, run_id, parent_trace_id FROM runs WHERE ${SAME_TAGS}
  ), observations AS (
    SELECT trace_id, attributes FROM spans WHERE ${SAME_TAGS}
      AND (kind = 'agent.run' OR (kind = 'operation' AND name = 'tool.call'))
    UNION ALL
    SELECT trace_id, attributes FROM errors WHERE ${SAME_TAGS} AND operation = 'tool.call'
  ), claims AS (
    SELECT trace_id, CASE WHEN attr.type = 'text' THEN attr.value END AS run_id
    FROM observations JOIN json_each(CASE WHEN json_valid(attributes) THEN attributes ELSE '{}' END) AS attr
      ON attr.key = 'agent.run.id'
    WHERE trace_id IS NOT NULL AND trace_id <> ''
  ), detached AS (
    SELECT trace_id, min(run_id) AS owner_id FROM claims
    WHERE trace_id NOT IN (
      SELECT trace_id FROM scoped_runs
      UNION ALL SELECT parent_trace_id FROM scoped_runs WHERE parent_trace_id IS NOT NULL
    )
    GROUP BY trace_id
    HAVING count(DISTINCT run_id) = 1 AND count(*) = count(run_id)
      AND length(trim(min(run_id))) > 0
      AND length(min(run_id)) < 512 AND instr(upper(min(run_id)), '[REDACTED') = 0
  ), owners AS (
    SELECT run_id, min(trace_id) AS run_trace FROM scoped_runs GROUP BY run_id HAVING count(*) = 1
  ), edges(child, parent) AS (
    SELECT trace_id, parent_trace_id FROM scoped_runs WHERE parent_trace_id IS NOT NULL
    UNION ALL
    SELECT trace_id, run_trace FROM detached JOIN owners ON owner_id = run_id
  ), adjacent(source, target) AS (
    SELECT child, parent FROM edges UNION ALL SELECT parent, child FROM edges
  )`;

async function traceChain({ db, traceId, tags }: { db: TraceQuery; traceId: string; tags: readonly SqlValue[] }): Promise<string[]> {
  // UNION visits each id once, including when a broken parent link forms a cycle.
  const rows = await db.query({
    sql: `WITH RECURSIVE ${TRACE_LINKS}, linked(trace_id) AS (
      VALUES (?)
      UNION
      SELECT target FROM linked JOIN adjacent ON source = linked.trace_id
    ) SELECT trace_id FROM linked ORDER BY trace_id`,
    params: [...tags, ...tags, ...tags, traceId],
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

interface RunEvidence { model?: string; toolError?: true }

/** Lifecycle success proves that the reply finished. A tool failure may have been recovered,
 * so surface it without rewriting the terminal status or inferring whether the task succeeded. */
function summarizeRun(row: SqliteTraceRow, evidence: RunEvidence = {}): SqliteTraceRow {
  const toolError = Number(row.tool_errors) > 0 || evidence.toolError;
  const model = typeof row.model === 'string' && row.model.trim() ? row.model : evidence.model ?? null;
  const summary = row.outcome === 'succeeded' && toolError ? 'succeeded_with_tool_errors' : row.outcome;
  return { ...row, model, summary };
}

/** Also covers older trace files and in-progress runs with no terminal totals yet. */
function summarizeRuns({ runs, events }: { runs: readonly SqliteTraceRow[]; events: TraceTimelineEvent[] }): SqliteTraceRow[] {
  const evidence = new Map<unknown, RunEvidence>();
  for (const event of events) {
    const facts = evidence.get(event.trace_id) ?? {};
    if (event.kind === 'turn' && typeof event.model === 'string' && event.model.trim()) facts.model ??= event.model;
    if (event.kind === 'tool_call' && event.is_error === 1) facts.toolError = true;
    evidence.set(event.trace_id, facts);
  }
  return runs.map(row => summarizeRun(row, evidence.get(row.trace_id)));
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
  for (const kind of EVENT_KINDS) {
    const rows = await db.query({ sql: `SELECT * FROM ${EVENTS[kind].table} ${where}`, params });
    for (const row of rows) events.push(asEvent(row, kind));
  }
  events.sort(compareEvents);
  return { traces, run: summarizeRuns({ runs: run, events }), events };
}

/** Reads the memory evidence of one run alongside its timeline: samples, payload sizes, budget cuts
 * and guard incidents, all scoped to the same resumed trace chain. */
export async function readTraceMemory({ db, by }: { readonly db: TraceQuery; readonly by: TraceTimelineSelector }, filter: TagFilter = {}): Promise<TraceMemoryView> {
  const timeline = await readTraceTimeline({ db, by }, filter);
  const empty = { traces: timeline.traces, run: timeline.run, turns: [], samples: [], toolCalls: [], budgets: [], errors: [] };
  if (timeline.notice !== undefined || timeline.traces.length === 0) {
    return { ...empty, errors: timeline.events.filter(event => event.kind === 'error'), notice: timeline.notice ?? 'No matching incident, run, or trace was found.' };
  }
  const scope = timeline.run[0] ?? timeline.events[0];
  if (scope === undefined) return empty;
  const params = [scope.app, scope.scenario, scope.commit, JSON.stringify(timeline.traces)] as string[];
  const where = `WHERE ${SAME_TAGS} AND trace_id IN (SELECT value FROM json_each(?))`;
  // A v1 file predates memory samples; the rest of the view still reads, with a notice instead of a SQL error.
  const hasSamples = (await db.query({ sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'resource_samples' }`)).length > 0;
  return {
    ...empty,
    turns: await db.query({ sql: `SELECT * FROM turns ${where} ORDER BY started_at IS NULL, started_at, turn_id`, params }),
    samples: hasSamples ? await db.query({ sql: `SELECT * FROM resource_samples ${where} ORDER BY ts, role, pid`, params }) : [],
    toolCalls: await db.query({ sql: `SELECT * FROM tool_calls ${where} ORDER BY started_at IS NULL, started_at, tool_call_id`, params }),
    budgets: await db.query({ sql: `SELECT * FROM spans ${where} AND (kind = 'budget' OR name LIKE 'budget.%') ORDER BY started_at, span_id`, params }),
    errors: await db.query({ sql: `SELECT * FROM errors ${where} ORDER BY occurred_at, error_id`, params }),
    ...(hasSamples ? {} : { notice: 'This trace file has no memory samples (schema v1); open it once with a current app to migrate it.' }),
  };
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
