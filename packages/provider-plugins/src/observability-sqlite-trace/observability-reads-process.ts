/** @file What the processes did: crashes, resource use, freezes, start-up steps and page paints. */
import type {
  AppStartupStepRow, ErrorLocation, FreezeRow, MemoryFigure, ObservabilityQuery, ObservabilityRows, PagePaintFigure, PagePaintRow,
  PagePaintTotalsRow, ProcessCrashRow, ProcessMemoryRow,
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

function crashMessage(facts: Parameters<typeof crashSummary>[0], message: string | null): string | null {
  const summary = crashSummary(facts);
  if (facts.errorType !== null) return message === summary ? null : message;
  if (message && message !== summary && !message.startsWith(summary + '. Records it had not yet written')) return message;
  const detail = message?.slice(summary.length + 1) ?? '';
  return defaultCrashMessage(facts.reason, detail);
}

function defaultCrashMessage(reason: Parameters<typeof crashSummary>[0]['reason'], detail: string): string {
  switch (reason) {
    case 'ended_unexpectedly': return 'The process stopped unexpectedly.' + detail;
    case 'oom': return 'The process ran out of memory.';
    case 'killed': return 'The process was forcibly stopped.';
    default: return 'The process crashed.';
  }
}

function crashRow(row: SqliteTraceRow): ProcessCrashRow {
  const facts = { errorType: textOf(row.error_type), errorCode: textOf(row.error_code), reason: textOf(row.reason) };
  const message = textOf(row.message);
  return {
    kind: 'process_crash', ...facts,
    crashId: String(row.crash_id), at: Number(row.occurred_at), role: String(row.role), launchId: textOf(row.launch_id),
    os: textOf(row.os), osVersion: textOf(row.os_version), arch: textOf(row.arch),
    cpuModel: textOf(row.cpu_model), memoryBytes: numberOf(row.memory_bytes),
    nodeVersion: textOf(row.node_version), electronVersion: textOf(row.electron_version),
    computerModel: textOf(row.computer_model), appVersion: textOf(row.app_version), exitCode: numberOf(row.exit_code), lastOperation: textOf(row.last_operation),
    traceId: textOf(row.trace_id), locations: locationsOf(textOf(row.locations)),
    // A crash whose message was not kept holds a summary in its place; that is not the message.
    message: crashMessage(facts, message),
  };
}

export function readCrashes(context: ReadContext, query: ProcessQuery): ObservabilityRows<ProcessCrashRow> {
  const limit = limitOf(query, 50, 500);
  if (!context.tables.has('crashes')) return none();
  // Older traces can hold crashes without any launch data. Preserve those rows.
  const computer = context.hasLaunches
    ? ', l.computer_model, l.os, l.os_version, l.arch, l.cpu_model, l.memory_bytes, l.node_version, l.electron_version' : '';
  const launch = context.hasLaunches ? 'LEFT JOIN launches l ON l.launch_id = c.launch_id' : '';
  // A crash carries its own version, so it needs no launch record.
  const { appVersion, ...machine } = query;
  const where = all([
    ofVersion('c.launch_id', machine, context),
    within('c.occurred_at', query, context), oneOf('c.role', query.roles),
    appVersion === undefined ? undefined : { sql: 'c.app_version = ?', params: [appVersion] },
  ]);
  const rows = context.query(`SELECT c.*${computer}, (SELECT e.message FROM errors e WHERE e.app = c.app AND e.scenario = c.scenario
      AND e."commit" = c."commit" AND e.error_id = c.crash_id) AS message
    FROM crashes c ${launch} WHERE ${where.sql} ORDER BY c.occurred_at DESC LIMIT ?`, [...where.params, limit + 1]);
  return page(rows.map(crashRow), limit);
}

const SAMPLE_VALUES = 'role, pid, rss, heap_used, external, array_buffers';

type SampleTable = 'process_samples' | 'resource_samples';

function sampleHasColumn(context: ReadContext, table: SampleTable, column: string): boolean {
  return context.tables.has(table) &&
    context.query(`PRAGMA table_info(${table})`, []).some(field => field.name === column);
}

function sampleColumn(context: ReadContext, table: SampleTable, column: 'machine_load_1' | 'cpu_cores'): string {
  return sampleHasColumn(context, table, column) ? column : 'NULL';
}

/** The store's own memory sampler and the samples sent as signals, as one set. The sampler stores one
 * reading once for each run then active, so its rows are read as distinct readings. */
function samplesSql(context: ReadContext, query: ProcessQuery): Condition {
  const sampled = all(scoped(context, 'ts', query));
  const sent = all(scoped(context, 'at', query));
  const signals = context.tables.has('process_samples')
    ? `UNION ALL SELECT at, ${SAMPLE_VALUES}, cpu_cores, ${sampleColumn(context, 'process_samples', 'machine_load_1')} FROM process_samples WHERE ${sent.sql}` : '';
  return {
    sql: `WITH samples(at, ${SAMPLE_VALUES}, cpu_cores, machine_load_1) AS (
      SELECT DISTINCT ts, ${SAMPLE_VALUES}, ${sampleColumn(context, 'resource_samples', 'cpu_cores')}, ${sampleColumn(context, 'resource_samples', 'machine_load_1')} FROM resource_samples WHERE ${sampled.sql} ${signals})`,
    params: [...sampled.params, ...(signals === '' ? [] : sent.params)],
  };
}

function sampleRow(row: SqliteTraceRow): ResourceSampleRow {
  return {
    kind: 'resource_sample', at: Number(row.at), role: String(row.role), pid: numberOf(row.pid), rss: numberOf(row.rss),
    heapUsed: numberOf(row.heap_used), external: numberOf(row.external), arrayBuffers: numberOf(row.array_buffers),
    cpuCores: numberOf(row.cpu_cores),
    ...machineLoadFigure(row),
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
    rssMin: numberOf(row.rss_min),
    heapUsedAverage: numberOf(row.heap_average), heapUsedMax: numberOf(row.heap_max), heapUsedMin: numberOf(row.heap_min),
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
    SELECT CAST(at / ? AS INTEGER) * ? AS bucket, role, count(*) AS samples, avg(rss) AS rss_average, max(rss) AS rss_max, min(rss) AS rss_min,
      avg(heap_used) AS heap_average, max(heap_used) AS heap_max, min(heap_used) AS heap_min, count(cpu_cores) AS cpu_samples, avg(cpu_cores) AS cpu_average, max(cpu_cores) AS cpu_max
    FROM samples GROUP BY bucket, role ORDER BY bucket, role LIMIT ?`, [...samples.params, width, width, limit + 1]);
  return page(rows.map(row => seriesRow(row, width)), limit);
}

const MEMORY_VALUES = ['rss', 'heap_used', 'external', 'array_buffers', 'sqlite_memory_used'] as const;

/** The readings with the launch that saved each. Only the store's own sampler reads SQLite's memory. */
function memorySamplesSql(context: ReadContext, query: ProcessQuery): Condition {
  const columns = 'role, pid, rss, heap_used, external, array_buffers';
  const sampled = all(scoped(context, 'ts', query));
  const sent = all(scoped(context, 'at', query));
  const signals = context.tables.has('process_samples')
    ? `UNION ALL SELECT launch_id, at, ${columns}, NULL FROM process_samples WHERE ${sent.sql}` : '';
  // `launch_id` is added to `resource_samples` with the file's first launch.
  return {
    sql: `samples(launch_id, at, ${columns}, sqlite_memory_used) AS (
      SELECT DISTINCT ${context.hasLaunches ? 'launch_id' : 'NULL'}, ts, ${columns}, sqlite_memory_used
      FROM resource_samples WHERE ${sampled.sql} ${signals})`,
    params: [...sampled.params, ...(signals === '' ? [] : sent.params)],
  };
}

function memoryFigure(row: SqliteTraceRow, value: (typeof MEMORY_VALUES)[number]): MemoryFigure {
  const earlyLow = numberOf(row[`${value}_early`]);
  const lateLow = numberOf(row[`${value}_late`]);
  // One moment is both the first third and the last, and says nothing about growth.
  const measured = earlyLow !== null && lateLow !== null && row.first_at !== row.last_at;
  return { earlyLow, lateLow, high: numberOf(row[`${value}_high`]), growth: measured ? lateLow - earlyLow : null };
}

function memoryRow(row: SqliteTraceRow): ProcessMemoryRow {
  return {
    role: String(row.role), pid: numberOf(row.pid), launchId: textOf(row.launch_id),
    firstAt: Number(row.first_at), lastAt: Number(row.last_at), samples: Number(row.samples),
    rss: memoryFigure(row, 'rss'), heapUsed: memoryFigure(row, 'heap_used'), external: memoryFigure(row, 'external'),
    arrayBuffers: memoryFigure(row, 'array_buffers'), sqlite: memoryFigure(row, 'sqlite_memory_used'),
  };
}

export function readProcessMemory(context: ReadContext, query: ProcessQuery): ObservabilityRows<ProcessMemoryRow> {
  const limit = limitOf(query, 100, 1_000);
  if (!context.tables.has('resource_samples')) return none();
  const samples = memorySamplesSql(context, query);
  const figures = MEMORY_VALUES.map(value => `min(CASE WHEN at <= first_at + (last_at - first_at) / 3 THEN ${value} END) AS ${value}_early,
      min(CASE WHEN at >= last_at - (last_at - first_at) / 3 THEN ${value} END) AS ${value}_late, max(${value}) AS ${value}_high`);
  const rows = context.query(`WITH ${samples.sql}, placed AS (
      SELECT *, min(at) OVER process AS first_at, max(at) OVER process AS last_at
      FROM samples WINDOW process AS (PARTITION BY launch_id, role, pid))
    SELECT launch_id, role, pid, first_at, last_at, count(*) AS samples, ${figures.join(',\n      ')}
    FROM placed GROUP BY launch_id, role, pid, first_at, last_at ORDER BY last_at DESC, role, pid LIMIT ?`, [...samples.params, limit + 1]);
  return page(rows.map(memoryRow), limit);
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

function machineLoadFigure(row: SqliteTraceRow): { machineLoad1?: number } {
  const machineLoad1 = numberOf(row.machine_load_1);
  return machineLoad1 === null ? {} : { machineLoad1 };
}

function paintRow(row: SqliteTraceRow): PagePaintRow {
  const navigation = textOf(row.navigation) as NonNullable<PagePaintRow['navigation']> | null;
  return {
    kind: 'page_paint', at: Number(row.at), page: String(row.page),
    firstContentMs: numberOf(row.first_content_ms), largestContentMs: numberOf(row.largest_content_ms),
    ...(navigation === null ? {} : { navigation }),
    firstByteMs: numberOf(row.first_byte_ms), interactionDelayMs: numberOf(row.interaction_delay_ms),
    layoutShift: numberOf(row.layout_shift),
    ...machineLoadFigure(row),
  };
}

function recentMachineLoadSql(context: ReadContext): string {
  const tables = [['process_samples', 'at'], ['resource_samples', 'ts']] as const;
  // Launch id scopes the comparison to the same machine and process lifetime.
  // A non-launch store can match an unassigned page with an unassigned sample from the same recording scope.
  const reads = tables.filter(([table]) => sampleHasColumn(context, table, 'machine_load_1')).map(([table, time]) => `
    SELECT s.machine_load_1, s.${time} AS sampled_at FROM ${table} s
    WHERE ${machineLoadScope(context, table)} AND s.app = p.app AND s.scenario = p.scenario
      AND s.${time} BETWEEN p.at - 60000 AND p.at AND s.machine_load_1 IS NOT NULL`);
  return reads.length === 0 ? 'NULL' :
    `(SELECT machine_load_1 FROM (${reads.join(' UNION ALL ')}) ORDER BY sampled_at DESC LIMIT 1)`;
}

function machineLoadScope(context: ReadContext, table: SampleTable): string {
  return sampleHasColumn(context, table, 'launch_id')
    ? 's.launch_id IS p.launch_id AND (p.launch_id IS NOT NULL OR s."commit" = p."commit")'
    : 'p.launch_id IS NULL AND s."commit" = p."commit"';
}

function paintsNewestFirst(context: ReadContext, query: ObservabilityQuery, limit: number): PagePaintRow[] {
  const condition = all([within('at', query, context), ofVersion('launch_id', query, context)]);
  return context.query(`SELECT p.*, ${recentMachineLoadSql(context)} AS machine_load_1
    FROM page_paints p WHERE ${condition.sql} ORDER BY p.at DESC LIMIT ?`, [...condition.params, limit + 1]).map(paintRow);
}

/** Timing spans from older recorders can describe a load or a transition without a saved view. */
function pageTimingHistory(context: ReadContext, query: ObservabilityQuery): { pageTimingHistoryOnly?: true } {
  const where = all([within('s.started_at', query, context), ofVersion('s.launch_id', query, context)]);
  const launch = context.hasLaunches ? 's.launch_id' : 'NULL';
  const paints = context.tables.has('page_paints') ? `AND NOT EXISTS (SELECT 1 FROM page_paints p
    WHERE p.app = s.app AND p.scenario = s.scenario AND p."commit" = s."commit"
      AND p.launch_id IS ${launch})` : '';
  const rows = context.query(`SELECT 1 FROM spans s WHERE ${where.sql} AND s.kind IN ('page', 'view') ${paints} LIMIT 1`, where.params);
  return rows.length === 0 ? {} : { pageTimingHistoryOnly: true };
}

export function readPagePaints(context: ReadContext, query: ObservabilityQuery): ObservabilityRows<PagePaintRow> {
  const limit = limitOf(query, 500, 5_000);
  const result = context.tables.has('page_paints') ? page(paintsNewestFirst(context, query, limit), limit) : none<PagePaintRow>();
  return { ...result, ...pageTimingHistory(context, query) };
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
  const history = pageTimingHistory(context, query);
  if (!context.tables.has('page_paints')) return { ...none(), ...history };
  const where = [within('at', query, context), ofVersion('launch_id', query, context)];
  const paints = newest(context, { table: 'page_paints', time: 'at', where, limit: context.scanLimit }).map(paintRow);
  const pages = new Map<string, PagePaintRow[]>();
  for (const paint of paints.slice(0, context.scanLimit)) {
    const own = pages.get(paint.page) ?? [];
    own.push(paint);
    pages.set(paint.page, own);
  }
  const result = page([...pages.values()].map(pageTotals).sort((left, right) => right.views - left.views), limit);
  return { rows: result.rows, truncated: result.truncated || paints.length > context.scanLimit, ...history };
}
