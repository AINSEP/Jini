import { serializeTraceAccess } from './contract.js';
import type { SqliteTraceDatabase, SqliteTraceRow, SqliteTraceTags, SqlValue } from './contract.js';
import { mergePages, queryPage, timeKeys, TracePage } from './reader-page.js';
import type { TraceContinuation, TracePageOptions, TraceQuery, TraceScopeQuery } from './reader-page.js';

export type { TraceContinuation, TracePageOptions } from './reader-page.js';

export type TraceTimelineSelector =
  | { readonly incidentId: string; readonly runId?: never; readonly traceId?: never }
  | { readonly runId: string; readonly incidentId?: never; readonly traceId?: never }
  | { readonly traceId: string; readonly incidentId?: never; readonly runId?: never };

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

type TimelineSection = 'traces' | 'run' | 'events';
type MemorySection = 'traces' | 'run' | 'turns' | 'samples' | 'toolCalls' | 'budgets' | 'errors';

export interface TraceTimeline {
  readonly continuation?: TraceContinuation<TimelineSection>;
  readonly traces: readonly string[];
  readonly run: readonly SqliteTraceRow[];
  readonly events: readonly TraceTimelineEvent[];
  readonly notice?: string;
}

/** One run's memory evidence: the RSS/heap samples, tool payload sizes, budget cuts and guard rows. */
export interface TraceMemoryView {
  readonly continuation?: TraceContinuation<MemorySection>;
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

const SCOPE_COLUMNS = 'app, scenario, "commit", trace_id';

function findMatches({ db, by, filter, errorColumns }: { db: TraceQuery; by: TraceTimelineSelector; filter: TagFilter; errorColumns: string }) {
  const scope = scopeFilter(filter);
  if (by.incidentId !== undefined) {
    return db.query({ sql: `SELECT ${errorColumns} FROM errors WHERE error_id = ?${scope.sql} LIMIT 2`, params: [by.incidentId, ...scope.params] });
  }
  if (by.runId !== undefined) {
    return db.query({
      sql: `SELECT app, scenario, "commit", min(trace_id) AS trace_id FROM runs WHERE run_id = ?${scope.sql}
        GROUP BY app, scenario, "commit" LIMIT 2`,
      params: [by.runId, ...scope.params],
    });
  }
  // The observability port can record a trace even when there is no AI sink or run row.
  const select = TRACE_TABLES.map(table => `SELECT app, scenario, "commit", trace_id FROM ${table} WHERE trace_id = ?${scope.sql}`);
  select.push(`SELECT app, scenario, "commit", parent_trace_id AS trace_id FROM runs WHERE parent_trace_id = ?${scope.sql}`);
  return db.query({ sql: select.join(' UNION ') + ' LIMIT 2', params: select.flatMap(() => [by.traceId, ...scope.params]) });
}

function sameScope(a: SqliteTraceRow, b: SqliteTraceRow): boolean {
  return a.app === b.app && a.scenario === b.scenario && a.commit === b.commit;
}

// Tool execution can be an independent HTTP request. Only an explicit agent.run.id from a
// scoped tool or agent observation can associate it with a run. Never connect two existing
// run chains or guess from timestamps. Attribute strings of 512 characters may be truncated.

// Explicit budget owners use the separate opaque identifier limit, so their full IDs can be matched.
const TRACE_LINKS = `
  scoped_runs AS (
    SELECT trace_id, run_id, parent_trace_id FROM runs WHERE ${SAME_TAGS}
  ), observations AS (
    SELECT trace_id, attributes, CASE WHEN kind = 'budget' THEN 'budget.run_id' ELSE 'agent.run.id' END AS owner_key
    FROM spans WHERE ${SAME_TAGS}
      AND (kind = 'agent.run' OR (kind = 'operation' AND name = 'tool.call')
        OR (kind = 'budget' AND name <> 'budget.event_log.total'))
    UNION ALL
    SELECT trace_id, attributes, 'agent.run.id' FROM errors WHERE ${SAME_TAGS} AND operation = 'tool.call'
  ), claims AS (
    SELECT trace_id, owner_key, CASE WHEN attr.type = 'text' THEN attr.value END AS run_id
    FROM observations JOIN json_each(CASE WHEN json_valid(attributes) THEN attributes ELSE '{}' END) AS attr
      ON attr.key = observations.owner_key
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
      AND max(CASE WHEN owner_key = 'budget.run_id' THEN 0 ELSE length(run_id) END) < 512
      AND instr(upper(min(run_id)), '[REDACTED') = 0
  ), owners AS (
    SELECT run_id, min(trace_id) AS run_trace FROM scoped_runs GROUP BY run_id HAVING count(*) = 1
  ), edges(child, parent) AS (
    SELECT trace_id, parent_trace_id FROM scoped_runs WHERE parent_trace_id IS NOT NULL
    UNION ALL
    SELECT trace_id, run_trace FROM detached JOIN owners ON owner_id = run_id
  ), adjacent(source, target) AS (
    SELECT child, parent FROM edges UNION ALL SELECT parent, child FROM edges
  )`;

// The previous reader had to bind the id list as one value so long resume chains cannot hit SQLite's placeholder limit.
// Keeping the chain in SQLite now uses the same number of bindings regardless of chain length.
function traceChain(traceId: string, tags: readonly SqlValue[]): TraceScopeQuery {
  // UNION visits each id once, including when a broken parent link forms a cycle.
  return {
    cte: `WITH RECURSIVE ${TRACE_LINKS}, linked(trace_id) AS (
      VALUES (?)
      UNION
      SELECT target FROM linked JOIN adjacent ON source = linked.trace_id
    ), partition(app, scenario, "commit") AS (VALUES (?, ?, ?))`,
    params: [...tags, ...tags, ...tags, traceId, ...tags],
  };
}

const LINKED = `r.trace_id IN (SELECT trace_id FROM linked)
  AND (r.app, r.scenario, r."commit") IN (SELECT * FROM partition)`;

function asEvent(row: SqliteTraceRow, kind: EventKind): TraceTimelineEvent {
  return kind === 'span' ? { ...row, span_kind: row.kind, kind } : { ...row, kind };
}

interface RunEvidence { model?: string; toolError?: boolean }

/** Lifecycle success proves that the reply finished. A tool failure may have been recovered,
 * so surface it without rewriting the terminal status or inferring whether the task succeeded. */
function summarizeRun(row: SqliteTraceRow, evidence: RunEvidence = {}): SqliteTraceRow {
  const toolError = Number(row.tool_errors) > 0 || evidence.toolError;
  const model = typeof row.model === 'string' && row.model.trim() ? row.model : evidence.model ?? null;
  const summary = row.outcome === 'succeeded' && toolError ? 'succeeded_with_tool_errors' : row.outcome;
  return { ...row, model, summary };
}

type ReaderInput = { readonly db: TraceQuery; readonly by: TraceTimelineSelector };
type ScopeNotice = { notice: string; incident?: SqliteTraceRow };

async function disconnectedRun(db: TraceQuery, runId: string, tags: string[], scope: TraceScopeQuery): Promise<boolean> {
  const rows = await db.query({
    sql: `${scope.cte} SELECT 1 FROM runs WHERE ${SAME_TAGS} AND run_id = ?
      AND trace_id NOT IN (SELECT trace_id FROM linked) LIMIT 1`,
    params: [...scope.params, ...tags, runId],
  });
  return rows.length > 0;
}

async function resolveScope({ db, by }: ReaderInput, filter: TagFilter, errorColumns = '*'): Promise<ScopeNotice | TraceScopeQuery> {
  const [match, other] = await findMatches({ db, by, filter, errorColumns });
  if (match === undefined) return { notice: 'No matching incident, run, or trace was found.' };
  // At most one match per partition is needed to detect ambiguity.
  if (other && !sameScope(match, other)) {
    return { notice: 'The ID matches multiple tag sets. Narrow the lookup by app, scenario, or commit.' };
  }
  // Older files can contain incidents without any trace to follow.
  if (match.trace_id === null) {
    return { incident: match, notice: 'This incident was recorded outside a traced run.' };
  }
  const tags = [match.app, match.scenario, match.commit] as string[];
  const scope = traceChain(match.trace_id as string, tags);
  // A shared run ID alone cannot join unrelated trace chains.
  if (by.runId !== undefined && await disconnectedRun(db, by.runId, tags, scope)) {
    return { notice: 'The run ID matches disconnected traces. Use a trace or incident ID.' };
  }
  return scope;
}

// SQLite's one-argument trim only strips spaces. Match the reader's JS model fallback.
const MODEL_WHITESPACE = 'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)';
const FROM_SAME_TRACE = 'e.app = r.app AND e.scenario = r.scenario AND e."commit" = r."commit" AND e.trace_id = r.trace_id';
const RUN_EVIDENCE = `
  (SELECT e.model FROM turns e WHERE ${FROM_SAME_TRACE} AND trim(e.model, ${MODEL_WHITESPACE}) <> ''
    ORDER BY e.started_at IS NULL, e.started_at, e.turn_id LIMIT 1) AS _evidence_model,
  EXISTS (SELECT 1 FROM tool_calls e WHERE ${FROM_SAME_TRACE} AND e.is_error = 1) AS _evidence_tool_error`;

/** Also covers older trace files and in-progress runs with no terminal totals yet. */
function projectRun({ _evidence_model, _evidence_tool_error, ...row }: SqliteTraceRow): SqliteTraceRow {
  return summarizeRun(row, { model: _evidence_model as string, toolError: _evidence_tool_error === 1 });
}

async function pageMetadata(
  db: TraceQuery, scope: TraceScopeQuery, columns: string, page: TracePage<TimelineSection> | TracePage<MemorySection>,
) {
  const traces = await page.take('traces', 1, after => queryPage(db, scope, {
    table: 'linked', columns: 'r.trace_id', keys: ['r.trace_id'],
  }, after), row => row.trace_id as string);
  const keys = [...timeKeys('r.started_at'), 'r.trace_id'];
  const run = await page.take('run', keys.length, after => queryPage(db, scope, {
    table: 'runs', columns: `${columns}, ${RUN_EVIDENCE}`, keys, predicate: LINKED,
  }, after), projectRun);
  return { traces, run };
}

async function hasResourceSamples(db: TraceQuery): Promise<boolean> {
  return (await db.query({ sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'resource_samples'" })).length > 0;
}

const identity = (row: SqliteTraceRow) => row;

function memorySources(hasSamples: boolean, errorColumns: string) {
  // Project metrics in SQLite so a large captured prompt or tool result never enters JS.
  // Keep the v1 projection for files without the newer metrics columns.
  const turnMetrics = hasSamples ? ', raw_frames, raw_bytes, events_json_bytes' : '';
  const toolMetrics = hasSamples ? ', input_bytes, output_bytes, image_count, image_bytes' : '';
  return {
    turns: { table: 'turns', columns: `trace_id, turn_id, started_at, ended_at, model${turnMetrics}`,
      keys: [...timeKeys('started_at'), 'turn_id', 'trace_id'] },
    toolCalls: { table: 'tool_calls', columns: `trace_id, turn_id, tool_call_id, name, started_at, ended_at, is_error${toolMetrics}`,
      keys: [...timeKeys('started_at'), 'tool_call_id', 'trace_id'] },
    samples: { table: 'resource_samples', columns: 'r.*',
      keys: ['ts', 'role', 'pid', 'trace_id', "coalesce(run_id, '')", "coalesce(turn_id, '')"] },
    budgets: { table: 'spans', columns: 'trace_id, span_id, kind, name, started_at, attributes',
      keys: ['started_at', 'span_id'], predicate: "(kind = 'budget' OR name LIKE 'budget.%')" },
    errors: { table: 'errors', columns: errorColumns, keys: ['occurred_at', 'error_id'] },
  };
}

/** Reads the memory evidence of one run alongside its timeline: samples, payload sizes, budget cuts
 * and guard incidents, all scoped to the same resumed trace chain. */
export async function readTraceMemory(
  input: ReaderInput, filter: TagFilter = {}, options: TracePageOptions<MemorySection> = {},
): Promise<TraceMemoryView> {
  const { db } = input;
  return serializeTraceAccess(db, async () => {
    const hasSamples = await hasResourceSamples(db);
    const errorColumns = `${SCOPE_COLUMNS}, error_id, operation, occurred_at, message${hasSamples ? ', code, details' : ''}`;
    const scope = await resolveScope(input, filter, errorColumns);
    // Untraced incidents still have one diagnostic row even though there is no chain to page.
    if ('notice' in scope) return emptyMemory(scope);
    return readMemoryPage({ db, scope, hasSamples, errorColumns, page: new TracePage(options) });
  });
}

function emptyMemory(scope: ScopeNotice): TraceMemoryView {
  return { traces: [], run: [], turns: [], samples: [], toolCalls: [], budgets: [],
    errors: scope.incident ? [asEvent(scope.incident, 'error')] : [], notice: scope.notice };
}

async function readMemoryPage({ db, scope, hasSamples, errorColumns, page }: {
  db: TraceQuery; scope: TraceScopeQuery; hasSamples: boolean; errorColumns: string; page: TracePage<MemorySection>;
}): Promise<TraceMemoryView> {
  const metadata = await pageMetadata(db, scope, `${SCOPE_COLUMNS}, run_id, model, started_at, ended_at, outcome, tool_errors`, page);
  const sources = memorySources(hasSamples, errorColumns);
  const take = (section: keyof typeof sources) => {
    const source = sources[section];
    const predicate = 'predicate' in source ? `${LINKED} AND ${source.predicate}` : LINKED;
    return page.take(section, source.keys.length, after => queryPage(db, scope, { ...source, predicate }, after), identity);
  };
  return {
    ...metadata, turns: await take('turns'), toolCalls: await take('toolCalls'),
    // A v1 trace lacks the sample table until a writer migrates it.
    samples: hasSamples ? await take('samples') : [],
    budgets: await take('budgets'), errors: await take('errors'),
    ...(hasSamples ? {} : { notice: 'This trace file has no memory samples (schema v1); open it once with a current app to migrate it.' }),
    ...page.continuation,
  };
}

/** Archived files have no tag partitions, so only explicit, unscoped incident lookups apply. */
async function archivedIncident(db: TraceQuery, by: TraceTimelineSelector, filter: TagFilter): Promise<TraceTimeline | undefined> {
  // The current schema takes precedence even if an archive table also exists.
  const tables = await db.query({
    sql: "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('errors', 'trace_errors')",
  });
  if (tables.length !== 1 || tables[0]?.name !== 'trace_errors') return undefined;
  // An untagged archive cannot answer a scoped lookup or reconstruct a run.
  if (by.incidentId === undefined || Object.values(filter).some(value => value !== undefined)) {
    return { traces: [], run: [], events: [], notice: 'Archived trace files only support unscoped incident lookups.' };
  }
  const rows = await db.query({
    sql: `SELECT error_id, at AS occurred_at, operation, trace_id, span_id, level, label, message, stack, synthetic
      FROM trace_errors WHERE error_id = ?`,
    params: [by.incidentId],
  });
  return {
    traces: [], run: [], events: rows.map(row => asEvent(row, 'error')),
    notice: rows.length ? 'Archived incident cause. Conversation events are unavailable.' : 'No matching archived incident was found.',
  };
}

async function timelineEvents(db: TraceQuery, scope: TraceScopeQuery, after?: readonly (string | number)[]) {
  const pages = [];
  for (const kind of EVENT_KINDS) {
    const { table, time, id, order } = EVENTS[kind];
    const keys = [...timeKeys(time), String(order), id, 'trace_id'];
    const rows = await queryPage(db, scope, { table, columns: 'r.*', keys, predicate: LINKED }, after);
    pages.push(rows.map(entry => ({ ...entry, row: asEvent(entry.row, kind) })));
  }
  return mergePages(pages);
}

/** Reads one conversation using only the database's query port. Tags narrow the lookup and scope every resumed segment.
 * Pass the continuation with the same selector and tags to read the next page. */
export async function readTraceTimeline(
  input: ReaderInput, filter: TagFilter = {}, options: TracePageOptions<TimelineSection> = {},
): Promise<TraceTimeline> {
  const { db, by } = input;
  return serializeTraceAccess(db, async () => {
    const archived = await archivedIncident(db, by, filter);
    if (archived) return archived;
    const scope = await resolveScope(input, filter);
    // Untraced incidents still have one diagnostic row even though there is no chain to page.
    if ('notice' in scope) {
      return { traces: [], run: [], events: scope.incident ? [asEvent(scope.incident, 'error')] : [], notice: scope.notice };
    }
    const page = new TracePage(options);
    const metadata = await pageMetadata(db, scope, 'r.*', page);
    const events = await page.take('events', 5, after => timelineEvents(db, scope, after), row => row as TraceTimelineEvent);
    return { ...metadata, events, ...page.continuation };
  });
}

export type TraceSessionRow = {
  traceId: string; runId: string | null; startedAt: number | null; endedAt: number | null;
};

type TraceScope = { db: SqliteTraceDatabase; tags: SqliteTraceTags };

function requiredText(value: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('Missing trace scope');
  return value;
}

function scopeValues({ app, scenario, commit }: SqliteTraceTags) {
  return [app, scenario, commit].map(requiredText);
}

/** Read only session metadata in the authorized partition. No traversal of trace links. */
export async function listSessionTraces(
  { db, tags, sessionId }: TraceScope & { sessionId: string },
  { limit = 50 }: { limit?: number } = {},
): Promise<TraceSessionRow[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new RangeError('Invalid trace limit');
  const params = [...scopeValues(tags), requiredText(sessionId), limit];
  const rows = await serializeTraceAccess(db, () => db.query({
    sql: `SELECT trace_id, run_id, started_at, ended_at FROM runs
      WHERE ${SAME_TAGS} AND session_id = ? ORDER BY started_at DESC, trace_id LIMIT ?`,
    params,
  }));
  return rows.map(row => ({
    traceId: row.trace_id as string, runId: row.run_id as string | null,
    startedAt: row.started_at as number | null, endedAt: row.ended_at as number | null,
  }));
}

const BATCH_SIZE = 100;
function openChild(table: string, hasAbandoned: boolean): string {
  // A terminal run and a result-less tool started before it ended identify legacy abandoned work,
  // including in an unmigrated file. The explicit flag remains valid through clock adjustments.
  const explicit = hasAbandoned ? 'OR child.abandoned = 1' : '';
  const abandoned = table === 'tool_calls'
    ? `AND NOT (COALESCE(runs.outcome IN ('succeeded', 'failed', 'cancelled')
      AND child.started_at <= runs.ended_at AND child.is_error = 0 AND child.output_chars IS NULL, 0) ${explicit})`
    : '';
  return `NOT EXISTS (SELECT 1 FROM ${table} child WHERE child.app = runs.app
    AND child.scenario = runs.scenario AND child."commit" = runs."commit"
    AND child.trace_id = runs.trace_id AND child.ended_at IS NULL ${abandoned})`;
}

const STANDALONE_TIMES: Readonly<Record<string, string>> = {
  spans: 'ended_at', turns: 'ended_at', tool_calls: 'ended_at', errors: 'occurred_at', resource_samples: 'ts',
};

interface Batch {
  db: SqliteTraceDatabase;
  scope: string[];
  cutoff: number;
  pressure: boolean;
  children: readonly string[];
  closedChildren: string;
  includeStandalone: boolean;
  pressureBatchSize: number;
}

function standaloneSelect(table: string): string {
  const time = STANDALONE_TIMES[table];
  // An open run owns its children. An open stand-alone span owns its correlated incident.
  return `SELECT '${table}' AS source, local.rowid AS id, local.${time} AS ended_at
    FROM ${table} local WHERE ${SAME_TAGS} AND local.${time} IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM runs owner WHERE owner.app = local.app AND owner.scenario = local.scenario
      AND owner."commit" = local."commit" AND owner.trace_id = local.trace_id)
    AND NOT EXISTS (SELECT 1 FROM spans active WHERE active.app = local.app AND active.scenario = local.scenario
      AND active."commit" = local."commit" AND active.trace_id = local.trace_id AND active.ended_at IS NULL)`;
}

function retentionCandidates({ db, scope, cutoff, pressure, children, closedChildren, includeStandalone }: Batch) {
  const selects = [`SELECT 'runs' AS source, trace_id AS id, ended_at FROM runs WHERE ${SAME_TAGS}
    AND ended_at IS NOT NULL AND ${closedChildren}`];
  // The public maintenance API preserves detached rows by default. Provider retention opts in.
  if (includeStandalone) selects.push(...children.map(standaloneSelect));
  return db.query({
    sql: `SELECT * FROM (${selects.join(' UNION ALL ')}) WHERE ended_at < ? OR ?
      ORDER BY ended_at, id, source LIMIT ?`,
    params: [...selects.flatMap(() => scope), cutoff, Number(pressure), BATCH_SIZE],
  });
}

class IncompleteTraceDeletionError extends Error {
  readonly code = 'sqlite_trace_incomplete_retention_delete' as const;
  constructor() { super('SQLite trace retention could not delete every selected trace row.'); }
}

async function deleteRuns({ db, scope, children }: Batch, rows: readonly SqliteTraceRow[]): Promise<void> {
  const ids = rows.filter(row => row.source === 'runs').map(row => row.id as string);
  if (!ids.length) return;
  const where = `${SAME_TAGS} AND trace_id IN (${ids.map(() => '?').join(',')})`;
  const params = [...scope, ...ids];
  for (const table of children) await db.run({ sql: `DELETE FROM ${table} WHERE ${where}`, params });
  const removed = await db.run({ sql: `DELETE FROM runs WHERE ${where} AND ended_at IS NOT NULL`, params });
  if (removed !== ids.length) throw new IncompleteTraceDeletionError();
}

async function deleteStandalone({ db, scope, children }: Batch, rows: readonly SqliteTraceRow[]): Promise<void> {
  for (const table of children) {
    const ids = rows.filter(row => row.source === table).map(row => row.id as number | bigint);
    if (!ids.length) continue;
    const removed = await db.run({
      sql: `DELETE FROM ${table} WHERE ${SAME_TAGS} AND rowid IN (${ids.map(() => '?').join(',')})`,
      params: [...scope, ...ids],
    });
    if (removed !== ids.length) throw new IncompleteTraceDeletionError();
  }
}

// Select and recheck eligibility under the same transaction snapshot as the deletes.
// An expired batch never consumes younger rows until the host measures its effect.
async function deleteBatch(input: Batch) {
  const rows = await retentionCandidates(input);
  const expired = rows.filter(row => Number(row.ended_at) < input.cutoff);
  // Take a fraction of the tail so an imprecise byte estimate does not clear all recent evidence.
  const limit = input.includeStandalone && rows.length < BATCH_SIZE
    ? Math.min(input.pressureBatchSize, Math.ceil(rows.length / 4)) : input.pressureBatchSize;
  const selected = expired.length ? expired : rows.slice(0, limit);
  await deleteRuns(input, selected);
  await deleteStandalone(input, selected);
  return { removed: selected.length, pressure: !expired.length };
}

function checkedNumber(value: number, minimum: number) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError('Invalid trace retention value');
  return value;
}

/** Maintain a dedicated, authorized trace database. The host measures storage including WAL. */
export async function pruneCompletedTraces({ db, tags, nowMs, maxAgeMs, maxBytes, usedBytes, includeStandalone = false }: TraceScope & {
  nowMs: number; maxAgeMs: number; maxBytes: number; usedBytes: () => Promise<number>; includeStandalone?: boolean;
}): Promise<{ removed: number; overBudget: boolean }> {
  const scope = scopeValues(tags);
  const cutoff = checkedNumber(nowMs, 0) - checkedNumber(maxAgeMs, 1);
  checkedNumber(maxBytes, 1);
  return serializeTraceAccess(db, async () => {
    let bytes = checkedNumber(await usedBytes(), 0);
    const children = ['turns', 'tool_calls', 'spans', 'errors'];
    // A v1 trace can be pruned directly, before any writer has migrated it.
    if (await hasResourceSamples(db)) children.push('resource_samples');
    const hasAbandoned = (await db.query({ sql: "SELECT 1 FROM pragma_table_info('tool_calls') WHERE name = 'abandoned'" })).length > 0;
    const closedChildren = ['turns', 'tool_calls', 'spans'].map(table => openChild(table, hasAbandoned)).join(' AND ');
    let removed = 0;
    let target = maxBytes;
    let pressureBatchSize = includeStandalone ? 1 : BATCH_SIZE;
    for (let count = 0; count < 8; count++) {
      const pressure = bytes > target;
      const batch = await db.transaction({ work: () => deleteBatch({ db, scope, cutoff, pressure, children, closedChildren, includeStandalone, pressureBatchSize }) });
      if (!batch.removed) break;
      removed += batch.removed;
      bytes = checkedNumber(await usedBytes(), 0);
      if (batch.pressure) {
        target = maxBytes - Math.ceil(maxBytes / 5);
        // Escalate bounded batches when many small rows contribute to excess storage.
        pressureBatchSize = Math.min(pressureBatchSize * 2, BATCH_SIZE);
      }
      if (bytes <= target && (batch.pressure || batch.removed < BATCH_SIZE)) break;
    }
    return { removed, overBudget: bytes > maxBytes };
  });
}
