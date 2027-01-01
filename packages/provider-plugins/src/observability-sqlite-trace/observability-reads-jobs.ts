import { recordedOutcome } from '@jini-ai/core/contracts/observability-module';
/**
 * @file Job runs and totals. A job still queued or running counts whatever its age: that is the
 * backlog. Only the latest attempt of a job can be waiting, running or stuck.
 */
import type {
  JobFailuresRow, JobRunRow, JobRunState, JobsQuery, JobStuckLimits, JobTotals, JobTotalsQuery, ObservabilityRows,
} from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceRow } from './contract.js';
import { failureKey, readFailureFacts } from './failure-facts.js';
import { windowOf } from './timings.js';
import {
  all, limitOf, none, numberOf, ofVersion, oneOf, page, textOf, within, type Condition, type ReadContext,
} from './observability-read-context.js';

const DEFAULT_STUCK_AFTER_MS = 15 * 60 * 1_000;
const MAX_FAILING_NAMES = 100;
const JOB_FAILURE_WINDOW = 50_000;
const OPEN = "j.state IN ('queued', 'running')";

const sameJob = 'n.job_id = j.job_id AND n.app = j.app AND n.scenario = j.scenario';
// Different release tags can write the same attempt in one millisecond. Break ties in insertion order.
const newerReport = '(n.at, n.rowid) > (j.at, j.rowid)';
/** A report of the same attempt under another tag (an update mid-job) replaces the earlier one. */
const CURRENT_REPORT = `NOT EXISTS (SELECT 1 FROM job_runs n WHERE ${sameJob} AND n.attempt = j.attempt AND ${newerReport})`;
const latestAttemptIn = (source: 'job_runs' | 'recent') => `NOT EXISTS (SELECT 1 FROM ${source} n WHERE ${sameJob}
  AND (n.attempt > j.attempt OR (n.attempt = j.attempt AND ${newerReport})))`;
const LATEST_ATTEMPT = latestAttemptIn('job_runs');

interface Judgement { readonly now: number; readonly stuckAfterMs: number | undefined; readonly limits: JobStuckLimits }

/** The job type's own limit, else the query's, else the host's, else the default. */
function limitFor(name: string, { stuckAfterMs, limits }: Judgement): number {
  const own = limits.byName !== undefined && Object.hasOwn(limits.byName, name) ? limits.byName[name] : undefined;
  return own ?? stuckAfterMs ?? limits.afterMs ?? DEFAULT_STUCK_AFTER_MS;
}

/** A queued job has waited since it was queued, a running one has run since it started. */
function isStuck(row: SqliteTraceRow, judgement: Judgement): boolean {
  if (row.state !== 'queued' && row.state !== 'running') return false;
  const since = numberOf(row.state === 'running' ? row.started_at : row.enqueued_at) ?? Number(row.at);
  return judgement.now - since > limitFor(String(row.name), judgement);
}

function waitedMs(row: SqliteTraceRow, now: number): number | null {
  const enqueuedAt = numberOf(row.enqueued_at);
  if (enqueuedAt === null) return null;
  const until = numberOf(row.started_at) ?? (row.state === 'queued' ? now : null);
  return until === null ? null : Math.max(0, until - enqueuedAt);
}

function jobRow(row: SqliteTraceRow, judgement: Judgement): JobRunRow {
  const traceId = textOf(row.trace_id);
  return {
    kind: 'job_run', at: Number(row.at), jobId: String(row.job_id), name: String(row.name), queue: textOf(row.queue),
    ...recordedOutcome({ outcome: row.state, code: row.error_code, missing: row.ended_at == null }),
    state: String(row.state) as JobRunState, attempt: Number(row.attempt), maxAttempts: numberOf(row.max_attempts),
    enqueuedAt: numberOf(row.enqueued_at), startedAt: numberOf(row.started_at), endedAt: numberOf(row.ended_at),
    errorCode: textOf(row.error_code), ...(traceId === null ? {} : { traceId }),
    waitedMs: waitedMs(row, judgement.now),
    stuck: Number(row.latest) === 1 && isStuck(row, judgement),
  };
}

/** The rows of the range, and the backlog from before it. */
function inScope(context: ReadContext, query: JobsQuery): Condition {
  const range = within('j.at', query, context);
  const until = range.params.slice(1);
  return { sql: `(${range.sql}) OR (${OPEN} AND j.at <= ? AND ${LATEST_ATTEMPT})`, params: [...range.params, ...until] };
}

export function readJobs(context: ReadContext, query: JobsQuery, limits: JobStuckLimits): ObservabilityRows<JobRunRow> {
  const limit = limitOf(query, 100, 1_000);
  if (!context.tables.has('job_runs')) return none();
  const where = all([
    inScope(context, query), ofVersion('j.launch_id', query, context), oneOf('j.state', query.states),
    { sql: CURRENT_REPORT, params: [] },
  ]);
  const rows = context.query(
    `SELECT j.*, ${LATEST_ATTEMPT} AS latest FROM job_runs j WHERE ${where.sql} ORDER BY j.at DESC LIMIT ?`,
    [...where.params, limit + 1]);
  const judgement = { now: context.now, stuckAfterMs: query.stuckAfterMs, limits };
  return page(rows.map(row => jobRow(row, judgement)), limit);
}

const NO_JOBS: JobTotals = {
  queued: 0, running: 0, stuck: null, oldestQueuedAt: null, succeeded: 0, failed: 0, canceled: 0, interrupted: 0,
  truncated: false,
};

function recentJobs(scope: 'backlog' | 'ended') {
  // Rank retries inside the requested period, including reports delivered after their end time.
  const bounds = scope === 'backlog' ? 'at <= ?' : 'at >= ? AND coalesce(ended_at, at) <= ?';
  return `WITH recent AS (SELECT rowid AS rowid, * FROM job_runs WHERE ${bounds}
    ORDER BY at DESC, rowid DESC LIMIT ${JOB_FAILURE_WINDOW + 1})`;
}

function sampleCut(context: ReadContext, cte: string, ...bounds: number[]): boolean {
  const [row] = context.query(`${cte} SELECT count(*) AS size FROM recent`, bounds);
  return Number(row?.size) > JOB_FAILURE_WINDOW;
}

function backlog(context: ReadContext, query: JobTotalsQuery, limits: JobStuckLimits) {
  const until = windowOf(query, () => context.now)[1];
  const cte = recentJobs('backlog');
  const where = all([
    { sql: `${OPEN} AND ${latestAttemptIn('recent')}`, params: [] },
    ofVersion('j.launch_id', query, context),
  ]);
  const found = context.query(`${cte} SELECT j.state, j.name, j.enqueued_at, j.started_at, j.at FROM recent j
    WHERE ${where.sql} ORDER BY j.at DESC LIMIT ?`, [until, ...where.params, context.scanLimit + 1]);
  const rows = found.slice(0, context.scanLimit);
  const judgement = { now: context.now, stuckAfterMs: query.stuckAfterMs, limits };
  const queued = rows.filter(row => row.state === 'queued');
  const queuedSince = queued.map(row => numberOf(row.enqueued_at) ?? Number(row.at));
  return {
    truncated: found.length > rows.length || sampleCut(context, cte, until),
    queued: queued.length,
    running: rows.length - queued.length,
    stuck: rows.filter(row => isStuck(row, judgement)).length,
    oldestQueuedAt: queuedSince.length === 0 ? null : queuedSince.reduce((oldest, value) => Math.min(oldest, value)),
  };
}

function activeNames(where: Condition): Condition {
  return {
    sql: `j.name IN (SELECT name FROM (
      SELECT j.name, j.state, max(coalesce(j.ended_at, j.at)) AS settled
      FROM recent j WHERE ${where.sql} AND j.state IN ('succeeded', 'failed')
      GROUP BY j.name) WHERE state = 'failed')`,
    params: where.params,
  };
}

function failuresByName(context: ReadContext, scope: Condition, query: JobTotalsQuery) {
  const where = all([scope, query.activeFailures ? activeNames(scope) : undefined]);
  const cte = recentJobs('ended');
  const bounds = windowOf(query, () => context.now);
  const names = context.query(`${cte}, names AS (
    SELECT j.name, count(*) AS runs, sum(j.state = 'failed') AS failed FROM recent j
    WHERE ${where.sql} GROUP BY j.name HAVING sum(j.state = 'failed') > 0 ORDER BY failed DESC, j.name LIMIT ?)
    SELECT names.*, (SELECT count(*) FROM recent) AS scanned FROM (SELECT 1) LEFT JOIN names ON 1 ORDER BY failed DESC, name`,
  [...bounds, ...where.params, MAX_FAILING_NAMES + 1]);
  const sampled = Number(names[0]?.scanned) > JOB_FAILURE_WINDOW;
  const listed = names.filter(row => row.name !== null).slice(0, MAX_FAILING_NAMES);
  if (listed.length === 0) return { rows: [], truncated: sampled };
  const facts = readFailureFacts({
    query: context.query, hasLaunches: context.hasLaunches, params: [...bounds, ...where.params],
    groups: listed.map(row => ['job', String(row.name)]), window: windowOf(query, () => context.now),
    seen: `${cte.slice('WITH '.length)}, seen(kind, name, at, failed, outcome, reason, trace_id, launch_id, settled_at, app, scenario, "commit") AS (
      SELECT 'job', j.name, coalesce(j.ended_at, j.at), j.state = 'failed', j.state, nullif(j.error_code, ''), j.trace_id, j.launch_id, coalesce(j.ended_at, j.at), j.app, j.scenario, j."commit"
      FROM recent j WHERE ${where.sql})`,
  });
  const rows: JobFailuresRow[] = listed.map(row => ({
    name: String(row.name), runs: Number(row.runs), failed: Number(row.failed), ...(sampled ? { sampled: true } : {}),
    failure: facts.get(failureKey('job', String(row.name)))!,
  }));
  return { rows, truncated: sampled || names.length > MAX_FAILING_NAMES };
}

/** By the latest attempt of each job, so a retried failure that then succeeded counts once. */
function ended(context: ReadContext, query: JobTotalsQuery) {
  const range = within('coalesce(j.ended_at, j.at)', query, context);
  const bounds = windowOf(query, () => context.now);
  const cte = recentJobs('ended');
  const where = all([
    // A report is never older than the end it reports, so this narrows by the time index.
    range, { sql: `NOT ${OPEN} AND ${latestAttemptIn('recent')}`, params: [] },
    ofVersion('j.launch_id', query, context),
  ]);
  const counts = new Map(context.query(
    `${cte} SELECT j.state, count(*) AS jobs FROM recent j WHERE ${where.sql} GROUP BY j.state`,
    [...bounds, ...where.params],
  ).map(row => [String(row.state), Number(row.jobs)]));
  const count = (state: JobRunState) => counts.get(state) ?? 0;
  const sampled = sampleCut(context, cte, ...bounds);
  const failures = query.activeFailures || count('failed') > 0 ? failuresByName(context, where, query) : undefined;
  return {
    ...(sampled ? { endedSampled: true as const } : {}),
    succeeded: count('succeeded'), failed: count('failed'), canceled: count('canceled'), interrupted: count('interrupted'),
    ...(failures === undefined || failures.rows.length === 0 ? {} : { failures: failures.rows }),
    ...(failures?.truncated ? { failuresTruncated: true } : {}),
  };
}

export function readJobTotals(context: ReadContext, query: JobTotalsQuery, limits: JobStuckLimits): JobTotals {
  if (!context.tables.has('job_runs')) return NO_JOBS;
  return { ...backlog(context, query, limits), ...ended(context, query) };
}
