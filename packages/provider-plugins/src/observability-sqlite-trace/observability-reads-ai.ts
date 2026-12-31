import { recordedOutcome } from '@jini-ai/core/contracts/observability-module';
/**
 * @file AI runs and their totals. Totals are added up from at most `scanLimit` of the newest runs in
 * the range, and say so with `truncated`.
 */
import type { AiTokenUsage } from '@jini-ai/core/contracts/ai-trace';
import type { FailureFacts } from '@jini-ai/core/contracts/observability';
import type { AiIdentity, AiRunRow, AiRunsQuery, AiTotalsRow, ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceRow } from './contract.js';
import { aiSettlement, failureKey, readFailureFacts } from './failure-facts.js';
import { windowOf } from './timings.js';
import {
  all, equals, limitOf, numberOf, ofVersion, page, percentile, sumOf, textOf, within, type Condition, type ReadContext,
} from './observability-read-context.js';

const OUTCOMES = ['succeeded', 'failed', 'cancelled'] as const;
const sameRun = (alias: string) => (
  `${alias}.app = r.app AND ${alias}.scenario = r.scenario AND ${alias}."commit" = r."commit" AND ${alias}.trace_id = r.trace_id`);
const CHILD_SAMPLE = 1_000;
type RunChildTable = 'turns' | 'tool_calls' | 'run_retries';

function childRows(table: RunChildTable, alias: 't' | 'c' | 'x', value: string, only = ''): string {
  // Bound each indexed child walk, including legacy runs whose finish never supplied counters.
  return `(SELECT ${value} FROM ${table} ${alias} WHERE ${alias}.rowid IN (
    SELECT child.rowid FROM ${table} child WHERE ${sameRun('child')} LIMIT ${CHILD_SAMPLE})${only})`;
}

const ofTurns = (value: string, only?: string) => childRows('turns', 't', value, only);
const ofTools = (value: string) => childRows('tool_calls', 'c', value);

function childCut(table: RunChildTable): string {
  return `EXISTS (SELECT 1 FROM ${table} child WHERE ${sameRun('child')} LIMIT 1 OFFSET ${CHILD_SAMPLE})`;
}

function timingSql({ tables }: ReadContext): { columns: string; join: string } {
  return tables.has('run_timings')
    ? { columns: 'w.waited_ms, w.first_reply_ms, w.approval_wait_ms, w.trace_id AS timed',
      join: `LEFT JOIN run_timings w ON ${sameRun('w')}` }
    : { columns: 'NULL AS waited_ms, NULL AS first_reply_ms, NULL AS approval_wait_ms, NULL AS timed', join: '' };
}

const sinceStart = (value: string, only = '') => `${ofTurns(`min(t.started_at + ${value})`, only)} - r.started_at`;

/** A file last written by an older version has no first-event column, and a reader adds none. */
function firstActivitySql({ query }: ReadContext): string {
  const added = query("SELECT 1 FROM pragma_table_info('turns') WHERE name = 'first_event_ms'").length > 0;
  return added ? sinceStart('t.first_event_ms') : 'NULL';
}

const RUN_SAMPLE_ORDER = 'r.started_at DESC, r.rowid DESC';

function runSql(context: ReadContext, where: string, active: boolean): string {
  const timing = timingSql(context);
  // Active-failure queries skip reconstructed metrics, including turn costs.
  const cost = context.showAiCost ? `coalesce(r.cost_usd, ${ofTurns('sum(t.cost_usd)')}) AS cost_usd,` : '';
  const retries = context.tables.has('run_retries') ? childRows('run_retries', 'x', 'count(*)') : '0';
  // The overview only opens identities and failures. Use stored counters here and leave expensive
  // per-run detail reconstruction to normal reads.
  if (active) return `SELECT r.rowid AS run_rowid, r.trace_id, r.run_id, r.agent_id, r.provider, r.model, r.started_at, r.ended_at,
    r.outcome, r.error_code, coalesce(r.turns, 0) AS turns, coalesce(r.tool_calls, 0) AS tool_calls,
    coalesce(r.tool_errors, 0) AS tool_errors, r.input_tokens, r.output_tokens,
    ${context.hasLaunches ? 'r.launch_id' : 'NULL AS launch_id'}, ${timing.columns}, NULL AS retry_count,
    NULL AS first_activity_ms, NULL AS first_text_ms,
    NULL AS cache_read_tokens, NULL AS cache_write_tokens, NULL AS reasoning_tokens, 0 AS child_cut
    FROM runs r ${timing.join} WHERE ${where} ORDER BY ${RUN_SAMPLE_ORDER} LIMIT ?`;
  return `SELECT r.rowid AS run_rowid, r.trace_id, r.run_id, r.agent_id, r.provider, r.model, ${context.hasLaunches ? 'r.launch_id' : 'NULL AS launch_id'},
      r.started_at, r.ended_at, r.outcome, r.error_code, ${cost}
      coalesce(r.turns, ${ofTurns('count(*)')}) AS turns,
      coalesce(r.tool_calls, ${ofTools('count(*)')}) AS tool_calls,
      coalesce(r.tool_errors, ${ofTools('coalesce(sum(c.is_error), 0)')}) AS tool_errors,
      coalesce(r.input_tokens, ${ofTurns('sum(t.input_tokens)')}) AS input_tokens,
      coalesce(r.output_tokens, ${ofTurns('sum(t.output_tokens)')}) AS output_tokens,
      ${ofTurns('sum(t.cache_read_tokens)')} AS cache_read_tokens,
      ${ofTurns('sum(t.cache_write_tokens)')} AS cache_write_tokens,
      ${ofTurns('sum(t.reasoning_tokens)')} AS reasoning_tokens,
      ${timing.columns}, ${retries} AS retry_count,
      ${firstActivitySql(context)} AS first_activity_ms,
      ${sinceStart('t.ttft_ms')} AS first_text_ms,
      (${childCut('turns')} OR ${childCut('tool_calls')}${context.tables.has('run_retries') ? ` OR ${childCut('run_retries')}` : ''}) AS child_cut
    FROM runs r ${timing.join} WHERE ${where} ORDER BY ${RUN_SAMPLE_ORDER} LIMIT ?`;
}

// These runtime counters report uncached prompt tokens and the two cache counters separately.
// Other providers report inclusive input. Keep the vendor counters on disk for existing consumers.
const SEPARATE_CACHE_INPUT: ReadonlySet<string> = new Set(['anthropic', 'claude', 'codebuddy', 'opencode', 'opencode-acp', 'pi']);

function totalInput(row: SqliteTraceRow): number | null {
  const input = numberOf(row.input_tokens);
  if (input === null || !SEPARATE_CACHE_INPUT.has(String(row.agent_id))) return input;
  return input + (numberOf(row.cache_read_tokens) ?? 0) + (numberOf(row.cache_write_tokens) ?? 0);
}

function usageOf(row: SqliteTraceRow): AiTokenUsage | null {
  const usage = {
    inputTokens: totalInput(row), outputTokens: numberOf(row.output_tokens),
    cacheReadTokens: numberOf(row.cache_read_tokens), cacheWriteTokens: numberOf(row.cache_write_tokens),
    reasoningTokens: numberOf(row.reasoning_tokens),
  };
  return Object.values(usage).every(value => value === null) ? null : usage;
}

/** A run that sent any timing has its retries counted, so none is `0`; otherwise nobody said. */
function retriesOf(row: SqliteTraceRow): number | null {
  if (row.retry_count === null) return null;
  const count = Number(row.retry_count);
  if (count > 0) return count;
  return row.timed === null ? null : 0;
}

function canShowCost(row: SqliteTraceRow): Pick<AiRunRow, 'costUsd'> {
  return Object.hasOwn(row, 'cost_usd') ? { costUsd: numberOf(row.cost_usd) } : {};
}

function runRow(row: SqliteTraceRow): AiRunRow {
  return {
    agentId: textOf(row.agent_id) ?? 'unknown', provider: textOf(row.provider), model: textOf(row.model),
    runId: textOf(row.run_id) ?? String(row.trace_id), traceId: String(row.trace_id), launchId: textOf(row.launch_id),
    startedAt: Number(row.started_at), endedAt: numberOf(row.ended_at),
    ...recordedOutcome({ outcome: row.outcome, code: row.error_code, missing: row.ended_at == null }),
    outcome: OUTCOMES.find(outcome => outcome === row.outcome) ?? null,
    usage: usageOf(row),
    ...canShowCost(row),
    waitedMs: numberOf(row.waited_ms),
    // What the host measured wins; without it the recorded turns say when text first arrived.
    firstReplyMs: numberOf(row.first_reply_ms) ?? numberOf(row.first_text_ms),
    firstActivityMs: numberOf(row.first_activity_ms),
    approvalWaitMs: numberOf(row.approval_wait_ms), retries: retriesOf(row),
    turns: Number(row.turns), toolCalls: Number(row.tool_calls), toolErrors: Number(row.tool_errors),
    errorCode: textOf(row.error_code),
    ...(Number(row.child_cut) === 1 ? { stepsSampled: true } : {}),
  };
}

function ofRuns(context: ReadContext, query: AiRunsQuery): Condition {
  return all([
    within('r.started_at', query, context), ofVersion('r.launch_id', query, context),
    equals('r.agent_id', query.agentId), equals('r.model', query.model), equals('r.outcome', query.outcome),
  ]);
}

const AI_NAME = "json_array(coalesce(r.agent_id, 'unknown'), r.provider, r.model)";

// The lookup walks the start-time index before applying selective model and outcome filters.
const AI_FAILURE_WINDOW = 50_001;

function boundedRuns(context: ReadContext, query: AiRunsQuery): Condition {
  const [since, until] = windowOf(query, () => context.now);
  const indexed = context.query("SELECT 1 FROM sqlite_schema WHERE name = 'runs_by_started'").length > 0;
  return indexed ? {
    sql: `r.rowid IN (SELECT rowid FROM runs WHERE started_at BETWEEN ? AND ?
      ORDER BY started_at DESC, rowid DESC LIMIT ${AI_FAILURE_WINDOW})`, params: [since, until],
  } : {
    sql: `r.rowid IN (SELECT rowid FROM runs ORDER BY rowid DESC LIMIT ${AI_FAILURE_WINDOW})`, params: [],
  };
}

/** Select active identities ahead of the list limit so fast failures are not hidden by healthy groups. */
function activeRuns(context: ReadContext, query: AiRunsQuery): Condition {
  const { outcome: _outcome, ...withoutOutcome } = query;
  const where = all([ofRuns(context, withoutOutcome), boundedRuns(context, query)]);
  return {
    sql: `${AI_NAME} IN (SELECT name FROM (
      SELECT ${AI_NAME} AS name, r.outcome, max(r.ended_at) AS ended
      FROM runs r WHERE ${where.sql} AND r.outcome IN ('succeeded', 'failed') AND r.ended_at IS NOT NULL
      GROUP BY name) WHERE outcome = 'failed')`,
    params: where.params,
  };
}

function runsNewestFirst(context: ReadContext, query: AiRunsQuery, rows: number, bounded?: Condition): AiRunRow[] {
  const where = all([ofRuns(context, query), bounded, query.activeFailures ? activeRuns(context, query) : undefined]);
  return context.query(runSql(context, where.sql, query.activeFailures === true), [...where.params, rows]).map(runRow);
}

/** Only inspect tool calls of the visible runs, using the same bounded child walk as the counters. */
function toolFailures(context: ReadContext, rows: readonly SqliteTraceRow[]): ReadonlyMap<string, FailureFacts> {
  const ids = rows.filter(row => Number(row.tool_errors) > 0).map(row => Number(row.run_rowid));
  if (!ids.length) return new Map();
  const hasDiagnostic = context.query("SELECT 1 FROM pragma_table_info('tool_calls') WHERE name = 'diagnostic_message'").length > 0;
  const diagnostic = hasDiagnostic ? "nullif(c.diagnostic_message, ''), " : '';
  const hasAbandoned = context.query("SELECT 1 FROM pragma_table_info('tool_calls') WHERE name = 'abandoned'").length > 0;
  const launch = context.hasLaunches ? 'r.launch_id' : 'NULL';
  return readFailureFacts({
    query: context.query, hasLaunches: context.hasLaunches, params: [JSON.stringify(ids)], window: [0, 0],
    seen: `seen(kind, name, at, failed, outcome, reason, trace_id, launch_id, settled_at, app, scenario, "commit") AS (
      SELECT 'tool_call', CAST(r.rowid AS TEXT), c.ended_at, c.is_error, NULL,
        coalesce(${diagnostic}c.failure_stage, c.error_class), r.trace_id, ${launch}, c.ended_at, r.app, r.scenario, r."commit"
      FROM runs r JOIN tool_calls c ON c.rowid IN (
        SELECT child.rowid FROM tool_calls child WHERE ${sameRun('child')} LIMIT ${CHILD_SAMPLE})
      WHERE r.rowid IN (SELECT value FROM json_each(?)) AND c.ended_at IS NOT NULL${hasAbandoned ? ' AND c.abandoned = 0' : ''})`,
  });
}

export function readAiRuns(context: ReadContext, query: AiRunsQuery): ObservabilityRows<AiRunRow> {
  const limit = limitOf(query, 100, 1_000);
  const where = all([ofRuns(context, query), query.activeFailures ? activeRuns(context, query) : undefined]);
  const result = page(context.query(runSql(context, where.sql, query.activeFailures === true), [...where.params, limit + 1]), limit);
  const failures = toolFailures(context, result.rows);
  const rows = result.rows.map(raw => {
    const row = runRow(raw);
    const toolFailure = failures.get(failureKey('tool_call', String(raw.run_rowid)));
    return toolFailure === undefined ? row : { ...row, toolFailure };
  });
  return { rows, truncated: result.truncated || rows.some(row => row.stepsSampled) };
}

function totalUsage(runs: readonly AiRunRow[]): AiTokenUsage {
  const sum = (field: keyof AiTokenUsage) => sumOf(runs.map(run => run.usage?.[field] ?? null));
  return {
    inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), cacheReadTokens: sum('cacheReadTokens'),
    cacheWriteTokens: sum('cacheWriteTokens'), reasoningTokens: sum('reasoningTokens'),
  };
}

function totalCost(runs: readonly AiRunRow[]): Pick<AiTotalsRow, 'costUsd'> {
  // Older readers and traces with cost disabled omit the field entirely.
  if (!runs.some(run => run.costUsd !== undefined)) return {};
  return { costUsd: sumOf(runs.map(run => run.costUsd ?? null)) };
}

function totalsRow(identity: AiIdentity, runs: readonly AiRunRow[]): AiTotalsRow {
  const firstReplies = runs.map(run => run.firstReplyMs);
  const waits = runs.map(run => run.waitedMs);
  return {
    ...identity,
    runs: runs.length,
    failedRuns: runs.filter(run => run.outcome === 'failed').length,
    usage: totalUsage(runs),
    ...totalCost(runs),
    retries: sumOf(runs.map(run => run.retries)),
    firstReplySamples: firstReplies.filter(value => value !== null).length,
    waitedSamples: waits.filter(value => value !== null).length,
    firstReplyP50Ms: percentile(firstReplies, 50), firstReplyP95Ms: percentile(firstReplies, 95),
    waitedP50Ms: percentile(waits, 50), waitedP95Ms: percentile(waits, 95),
  };
}

/** Each totals row with why its runs failed. The outcome filter is left out: whether a row still
 * fails is judged by its newest run, whatever the read was asked to list. */
function withFailures(context: ReadContext, query: AiRunsQuery, rows: readonly AiTotalsRow[]): readonly AiTotalsRow[] {
  const selected = rows.filter(row => row.failedRuns > 0)
    .map(row => ['run', JSON.stringify([row.agentId, row.provider, row.model])] as const);
  if (selected.length === 0) return rows;
  const { outcome: _, ...unfiltered } = query;
  const where = all([ofRuns(context, unfiltered), boundedRuns(context, query)]);
  const sample = all([ofRuns(context, query), boundedRuns(context, query), query.activeFailures ? activeRuns(context, query) : undefined]);
  const hasDiagnostics = context.query("SELECT 1 FROM pragma_table_info('runs') WHERE name = 'diagnostic_message'").length > 0;
  const diagnostic = hasDiagnostics ? "nullif(r.diagnostic_message, ''), " : '';
  const launch = context.hasLaunches ? 'r.launch_id' : 'NULL';
  const facts = readFailureFacts({
    query: context.query, hasLaunches: context.hasLaunches, decisions: 'settled', groups: selected,
    params: [...sample.params, context.scanLimit, ...where.params], window: windowOf(query, () => context.now),
    seen: `sample AS (
      SELECT r.rowid AS id FROM runs r WHERE ${sample.sql} ORDER BY ${RUN_SAMPLE_ORDER} LIMIT ?),
      settled(kind, name, at, failed, outcome, reason, trace_id, launch_id, settled_at, app, scenario, "commit", id) AS (
      SELECT 'run', json_array(coalesce(r.agent_id, 'unknown'), r.provider, r.model), r.started_at,
        coalesce(r.outcome = 'failed', 0), r.outcome, coalesce(${diagnostic}nullif(r.error_code, ''), NULL),
        r.trace_id, ${launch}, ${aiSettlement}, r.app, r.scenario, r."commit", r.rowid
      FROM runs r WHERE ${where.sql}),
      seen AS (SELECT * FROM settled WHERE id IN (SELECT id FROM sample))`,
  });
  return rows.map(row => {
    const failure = row.failedRuns > 0 ? facts.get(failureKey('run', JSON.stringify([row.agentId, row.provider, row.model]))) : undefined;
    return failure === undefined ? row : { ...row, failure };
  });
}

export function readAiTotals(context: ReadContext, query: AiRunsQuery): ObservabilityRows<AiTotalsRow> {
  const limit = limitOf(query, 100, 1_000);
  const candidateScope = boundedRuns(context, query);
  const [scan] = context.query(`SELECT count(*) AS size FROM (SELECT 1 FROM runs r WHERE ${candidateScope.sql})`, candidateScope.params);
  const runs = runsNewestFirst(context, query, context.scanLimit + 1, candidateScope);
  const groups = new Map<string, { identity: AiIdentity; runs: AiRunRow[] }>();
  for (const run of runs.slice(0, context.scanLimit)) {
    const identity = { agentId: run.agentId, provider: run.provider, model: run.model };
    const key = JSON.stringify(Object.values(identity));
    const group = groups.get(key) ?? { identity, runs: [] };
    group.runs.push(run);
    groups.set(key, group);
  }
  const sampled = runs.length > context.scanLimit || Number(scan?.size) >= AI_FAILURE_WINDOW;
  const rows = [...groups.values()].map(group => totalsRow(group.identity, group.runs))
    .sort((left, right) => right.runs - left.runs);
  const active = query.activeFailures ? withFailures(context, query, rows).filter(row => row.failure?.stillFailing)
    .sort((left, right) => right.failure!.lastFailedAt - left.failure!.lastFailedAt) : rows;
  const result = page(active, limit);
  const visible = sampled ? result.rows.map(row => ({ ...row, sampled: true as const })) : result.rows;
  return { rows: query.activeFailures ? visible : withFailures(context, query, visible), truncated: result.truncated || sampled || runs.some(row => row.stepsSampled) };
}
