/** @file What the processes did: crashes, resource use, freezes, start-up steps and page paints. */
import type {
  AppStartupStepRow, ErrorLocation, FreezeRow, ObservabilityQuery, ObservabilityRows, PagePaintFigure, PagePaintRow,
  PagePaintTotalsRow, ProcessCrashRow,
  ProcessQuery, ResourceSampleRow, ResourceSeriesQuery, ResourceSeriesRow, StartupStepsQuery,
} from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceRow } from './contract.js';
import { crashSummary } from './crash-import.js';
import {
  all, equals, limitOf, none, numberOf, ofVersion, oneOf, page, percentile, textOf, within, type Condition, type ReadContext,
} from './observability-read-context.js';
import { TraceTimingError } from './timings.js';

/** The newest rows of one table that has a time column. */
function newest(context: ReadContext, { table, time, where, limit }: {
  table: string; time: string; where: readonly (Condition | undefined)[]; limit: number;
}): SqliteTraceRow[] {
  const condition = all(where);
  return context.query(`SELECT * FROM ${table} WHERE ${condition.sql} ORDER BY ${time} DESC LIMIT ?`,
    [...condition.params, limit + 1]);
}

function scoped(context: ReadContext, time: string, query: ProcessQuery): (Condition | undefined)[] {
  return [within(time, query, context), ofVersion('launch_id', query, context), oneOf('role', query.roles)];
}

function locationsOf(value: string | null): readonly ErrorLocation[] {
  try {
    const parsed: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? parsed as ErrorLocation[] : [];
  } catch {
    return [];
  }
}

function crashRow(row: SqliteTraceRow): ProcessCrashRow {
  const facts = { errorType: textOf(row.error_type), errorCode: textOf(row.error_code), reason: textOf(row.reason) };
  const message = textOf(row.message);
  return {
    kind: 'process_crash', ...facts,
    crashId: String(row.crash_id), at: Number(row.occurred_at), role: String(row.role), launchId: textOf(row.launch_id),
    appVersion: textOf(row.app_version), exitCode: numberOf(row.exit_code), lastOperation: textOf(row.last_operation),
    traceId: textOf(row.trace_id), locations: locationsOf(textOf(row.locations)),
    // A crash whose message was not kept holds a summary in its place; that is not the message.
    message: message === crashSummary(facts) ? null : message,
  };
}

export function readCrashes(context: ReadContext, query: ProcessQuery): ObservabilityRows<ProcessCrashRow> {
  const limit = limitOf(query, 50, 500);
  if (!context.tables.has('crashes')) return none();
  // A crash carries its own version, so it needs no launch record.
  const where = all([
    within('c.occurred_at', query, context), oneOf('c.role', query.roles),
    query.appVersion === undefined ? undefined : { sql: 'c.app_version = ?', params: [query.appVersion] },
  ]);
  const rows = context.query(`SELECT c.*, (SELECT e.message FROM errors e WHERE e.app = c.app AND e.scenario = c.scenario
      AND e."commit" = c."commit" AND e.error_id = c.crash_id) AS message
    FROM crashes c WHERE ${where.sql} ORDER BY c.occurred_at DESC LIMIT ?`, [...where.params, limit + 1]);
  return page(rows.map(crashRow), limit);
}

const SAMPLE_VALUES = 'role, pid, rss, heap_used, external, array_buffers';

/** The store's own memory sampler and the samples sent as signals, as one set. The sampler stores one
 * reading once for each run then active, so its rows are read as distinct readings. */
function samplesSql(context: ReadContext, query: ProcessQuery): Condition {
  const sampled = all(scoped(context, 'ts', query));
  const sent = all(scoped(context, 'at', query));
  const signals = context.tables.has('process_samples')
    ? `UNION ALL SELECT at, ${SAMPLE_VALUES}, cpu_cores FROM process_samples WHERE ${sent.sql}` : '';
  return {
    sql: `WITH samples(at, ${SAMPLE_VALUES}, cpu_cores) AS (
      SELECT DISTINCT ts, ${SAMPLE_VALUES}, NULL FROM resource_samples WHERE ${sampled.sql} ${signals})`,
    params: [...sampled.params, ...(signals === '' ? [] : sent.params)],
  };
}

function sampleRow(row: SqliteTraceRow): ResourceSampleRow {
  return {
    kind: 'resource_sample', at: Number(row.at), role: String(row.role), pid: numberOf(row.pid), rss: numberOf(row.rss),
    heapUsed: numberOf(row.heap_used), external: numberOf(row.external), arrayBuffers: numberOf(row.array_buffers),
    cpuCores: numberOf(row.cpu_cores),
  };
}

export function readResourceSamples(context: ReadContext, query: ProcessQuery): ObservabilityRows<ResourceSampleRow> {
  const limit = limitOf(query, 1_000, 10_000);
  // A file from before the sampler, not yet written to by a newer store, has neither sample table.
  if (!context.tables.has('resource_samples')) return none();
  const samples = samplesSql(context, query);
  const rows = context.query(`${samples.sql} SELECT * FROM samples ORDER BY at DESC LIMIT ?`, [...samples.params, limit + 1]);
  return page(rows.map(sampleRow), limit);
}

/** The asked width, or a wider multiple of it when the range would otherwise not fit the limit. */
function bucketWidth(context: ReadContext, samples: Condition, { bucketMs, limit }: { bucketMs: number; limit: number }): number {
  const [range] = context.query(
    `${samples.sql} SELECT count(DISTINCT role) AS roles, min(at) AS first, max(at) AS last FROM samples`, samples.params);
  const buckets = Math.floor(limit / Math.max(1, Number(range?.roles ?? 0)));
  const span = Number(range?.last ?? 0) - Number(range?.first ?? 0) + 1;
  // One bucket is spare: buckets start on multiples of the width, not on the first sample.
  return bucketMs * Math.max(1, Math.ceil(span / (bucketMs * Math.max(1, buckets - 1))));
}

function seriesRow(row: SqliteTraceRow, bucketMs: number): ResourceSeriesRow {
  return {
    bucketStart: Number(row.bucket), bucketMs, role: String(row.role), samples: Number(row.samples),
    rssAverage: numberOf(row.rss_average), rssMax: numberOf(row.rss_max),
    heapUsedAverage: numberOf(row.heap_average), heapUsedMax: numberOf(row.heap_max),
    cpuSamples: Number(row.cpu_samples), cpuCoresAverage: numberOf(row.cpu_average), cpuCoresMax: numberOf(row.cpu_max),
  };
}

export function readResourceSeries(context: ReadContext, query: ResourceSeriesQuery): ObservabilityRows<ResourceSeriesRow> {
  const limit = limitOf(query, 500, 5_000);
  if (!Number.isSafeInteger(query.bucketMs) || query.bucketMs < 1) {
    throw new TraceTimingError('sqlite_trace_invalid_timing_query', 'Resource series bucketMs must be a whole number of milliseconds.');
  }
  if (!context.tables.has('resource_samples')) return none();
  const samples = samplesSql(context, query);
  const width = bucketWidth(context, samples, { bucketMs: query.bucketMs, limit });
  const rows = context.query(`${samples.sql}
    SELECT CAST(at / ? AS INTEGER) * ? AS bucket, role, count(*) AS samples, avg(rss) AS rss_average, max(rss) AS rss_max,
      avg(heap_used) AS heap_average, max(heap_used) AS heap_max, count(cpu_cores) AS cpu_samples, avg(cpu_cores) AS cpu_average, max(cpu_cores) AS cpu_max
    FROM samples GROUP BY bucket, role ORDER BY bucket, role LIMIT ?`, [...samples.params, width, width, limit + 1]);
  return page(rows.map(row => seriesRow(row, width)), limit);
}

function freezeRow(row: SqliteTraceRow): FreezeRow {
  return {
    kind: 'freeze', at: Number(row.at), role: String(row.role), operation: textOf(row.operation),
    durationMs: Number(row.duration_ms),
  };
}

export function readFreezes(context: ReadContext, query: ProcessQuery): ObservabilityRows<FreezeRow> {
  const limit = limitOf(query, 200, 2_000);
  if (!context.tables.has('freezes')) return none();
  return page(newest(context, { table: 'freezes', time: 'at', where: scoped(context, 'at', query), limit }).map(freezeRow), limit);
}

function stepRow(row: SqliteTraceRow): AppStartupStepRow {
  return {
    kind: 'startup_step', step: String(row.step), name: String(row.name), role: String(row.role),
    startedAt: Number(row.started_at), durationMs: Number(row.duration_ms),
    outcome: String(row.outcome) as AppStartupStepRow['outcome'], errorCode: textOf(row.error_code),
    launchId: textOf(row.launch_id),
  };
}

export function readStartupSteps(context: ReadContext, query: StartupStepsQuery): ObservabilityRows<AppStartupStepRow> {
  const limit = limitOf(query, 200, 2_000);
  if (!context.tables.has('startup_steps')) return none();
  const where = [...scoped(context, 'started_at', query), equals('launch_id', query.launchId)];
  return page(newest(context, { table: 'startup_steps', time: 'started_at', where, limit }).map(stepRow), limit);
}

function paintRow(row: SqliteTraceRow): PagePaintRow {
  const navigation = textOf(row.navigation) as NonNullable<PagePaintRow['navigation']> | null;
  return {
    kind: 'page_paint', at: Number(row.at), page: String(row.page),
    firstContentMs: numberOf(row.first_content_ms), largestContentMs: numberOf(row.largest_content_ms),
    ...(navigation === null ? {} : { navigation }),
    firstByteMs: numberOf(row.first_byte_ms), interactionDelayMs: numberOf(row.interaction_delay_ms),
    layoutShift: numberOf(row.layout_shift),
  };
}

function paintsNewestFirst(context: ReadContext, query: ObservabilityQuery, limit: number): PagePaintRow[] {
  const where = [within('at', query, context), ofVersion('launch_id', query, context)];
  return newest(context, { table: 'page_paints', time: 'at', where, limit }).map(paintRow);
}

export function readPagePaints(context: ReadContext, query: ObservabilityQuery): ObservabilityRows<PagePaintRow> {
  const limit = limitOf(query, 500, 5_000);
  if (!context.tables.has('page_paints')) return none();
  return page(paintsNewestFirst(context, query, limit), limit);
}

function figureOf(values: readonly (number | null | undefined)[]): PagePaintFigure {
  const known = values.filter(value => value !== null && value !== undefined);
  return { samples: known.length, p50: percentile(known, 50), p95: percentile(known, 95) };
}

/** `paints` is one page's views, newest first and never empty. */
function pageTotals(paints: readonly PagePaintRow[]): PagePaintTotalsRow {
  return {
    page: paints[0]!.page,
    views: paints.length,
    firstContentMs: figureOf(paints.map(paint => paint.firstContentMs)),
    largestContentMs: figureOf(paints.map(paint => paint.largestContentMs)),
    firstByteMs: figureOf(paints.map(paint => paint.firstByteMs)),
    interactionDelayMs: figureOf(paints.map(paint => paint.interactionDelayMs)),
    layoutShift: figureOf(paints.map(paint => paint.layoutShift)),
    lastSeenAt: paints[0]!.at,
  };
}

export function readPagePaintTotals(context: ReadContext, query: ObservabilityQuery): ObservabilityRows<PagePaintTotalsRow> {
  const limit = limitOf(query, 100, 1_000);
  if (!context.tables.has('page_paints')) return none();
  const paints = paintsNewestFirst(context, query, context.scanLimit);
  const pages = new Map<string, PagePaintRow[]>();
  for (const paint of paints.slice(0, context.scanLimit)) {
    const own = pages.get(paint.page) ?? [];
    own.push(paint);
    pages.set(paint.page, own);
  }
  const result = page([...pages.values()].map(pageTotals).sort((left, right) => right.views - left.views), limit);
  return { rows: result.rows, truncated: result.truncated || paints.length > context.scanLimit };
}
