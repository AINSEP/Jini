/** @file The columns for page speed, jobs, memory, freezes and start-up. */
import type {
  AppStartupStepRow, FreezeRow, JobRunRow, ObservabilityExportStatus, PagePaintTotalsRow, ProcessMemoryRow,
} from '@jini-ai/core/contracts/observability-module';
import { moment, slowEnd, type ColumnContext } from './columns.js';
import { formatTime, type ColumnSpec } from './model.js';
import type { MemoryRow } from './series.js';

const failed = (bad: boolean) => (bad ? 'problem' as const : undefined);

function jobTone(row: JobRunRow) {
  return row.stuck ? 'warning' as const : failed(row.state === 'failed');
}

/** How long it ran; to nothing when it has not ended. */
function ranMs({ startedAt, endedAt }: JobRunRow): number | null {
  return startedAt === null || endedAt === null ? null : endedAt - startedAt;
}

type PaintMeasure = 'firstContentMs' | 'largestContentMs' | 'firstByteMs' | 'interactionDelayMs' | 'layoutShift';

export function pageColumns({ translate }: ColumnContext): readonly ColumnSpec<PagePaintTotalsRow>[] {
  const typical = (measure: PaintMeasure) => (row: PagePaintTotalsRow) => row[measure].p50;
  const slow = (measure: PaintMeasure) => slowEnd<PagePaintTotalsRow>(
    { samples: row => row[measure].samples, figure: row => row[measure].p95 }, translate);
  return [
    { label: 'Page', primary: true, value: row => row.page },
    { label: 'Views', unit: 'count', value: row => row.views },
    { label: 'Main content, typical', unit: 'ms', hint: 'P50', measure: 'load', dropOrder: 5, value: typical('largestContentMs') },
    { label: 'Main content, slow', unit: 'ms', hint: 'P95', measure: 'load', emphasis: 'slow', primary: true, sortFirst: true,
      ...slow('largestContentMs') },
    { label: 'First content, slow', unit: 'ms', hint: 'P95', measure: 'load', dropOrder: 4, ...slow('firstContentMs') },
    { label: 'First byte, slow', unit: 'ms', hint: 'P95', measure: 'load', dropOrder: 3, ...slow('firstByteMs') },
    { label: 'Input delay, slow', unit: 'ms', hint: 'P95', dropOrder: 2, ...slow('interactionDelayMs') },
    { label: 'Layout shift, slow', hint: 'P95', dropOrder: 1, ...slow('layoutShift') },
  ];
}

export function jobColumns({ translate, locale }: ColumnContext): readonly ColumnSpec<JobRunRow>[] {
  return [
    { label: 'Job', primary: true, value: row => row.name },
    { label: 'State', underName: true, tone: jobTone, value: row => (row.stuck ? `${translate('stuck')}, ${translate(row.state)}` : translate(row.state)) },
    { label: 'Queue', dropOrder: 1, value: row => row.queue },
    { label: 'Attempt', unit: 'count', dropOrder: 2, value: row => row.attempt },
    { label: 'Waited', unit: 'ms', measure: 'job', dropOrder: 3, value: row => row.waitedMs },
    { label: 'Ran', unit: 'ms', measure: 'job', emphasis: 'slow', value: ranMs },
    // A failed job whose app gave no code still says so; a blank cell reads as no error.
    { label: 'Error', dropOrder: 4, value: row => row.errorCode || (row.state === 'failed' ? translate('no reason given') : null) },
    { label: 'When', primary: true, sortFirst: true, ...moment(row => row.at, locale) },
  ];
}

export function memoryColumns({ translate }: ColumnContext): readonly ColumnSpec<MemoryRow>[] {
  const core = translate('Share of one processor core: 100% is one core fully used.');
  return [
    { label: 'Process', primary: true, value: row => row.role },
    { label: 'Memory, average', unit: 'bytes', measure: 'memory', value: row => row.rssAverage },
    { label: 'Memory, peak', unit: 'bytes', measure: 'memory', emphasis: 'slow', primary: true, sortFirst: true, value: row => row.rssPeak },
    { label: 'JavaScript heap, peak', unit: 'bytes', measure: 'memory', dropOrder: 1, value: row => row.heapPeak },
    { label: 'Processor, average', unit: 'percent', measure: 'processor', dropOrder: 2, hint: core, value: row => row.cpuAverage },
    { label: 'Processor, peak', unit: 'percent', measure: 'processor', hint: core, value: row => row.cpuPeak },
  ];
}

export function memoryGrowthColumns({ locale }: ColumnContext): readonly ColumnSpec<ProcessMemoryRow>[] {
  return [
    { label: 'Process', primary: true, value: row => (row.pid === null ? row.role : `${row.role} (${row.pid})`) },
    { label: 'Memory, growth', unit: 'bytes', measure: 'memory', emphasis: 'slow', primary: true, sortFirst: true, value: row => row.rss.growth },
    { label: 'Memory, peak', unit: 'bytes', measure: 'memory', dropOrder: 4, value: row => row.rss.high },
    { label: 'JavaScript heap, growth', unit: 'bytes', measure: 'memory', value: row => row.heapUsed.growth },
    { label: 'Outside the heap, growth', unit: 'bytes', measure: 'memory', dropOrder: 3, value: row => row.external.growth },
    { label: 'SQLite, growth', unit: 'bytes', measure: 'memory', dropOrder: 2, value: row => row.sqlite.growth },
    { label: 'First reading', dropOrder: 1, ...moment(row => row.firstAt, locale) },
    { label: 'Last reading', ...moment(row => row.lastAt, locale) },
  ];
}

export function freezeColumns({ locale }: ColumnContext): readonly ColumnSpec<FreezeRow>[] {
  return [
    { label: 'Process', primary: true, value: row => row.role },
    { label: 'While doing', underName: true, value: row => row.operation },
    { label: 'Lasted', unit: 'ms', emphasis: 'slow', primary: true, sortFirst: true, value: row => row.durationMs },
    { label: 'When', ...moment(row => row.at, locale) },
  ];
}

export function startupColumns({ translate, locale }: ColumnContext): readonly ColumnSpec<AppStartupStepRow>[] {
  return [
    { label: 'Name', primary: true, value: row => row.name },
    { label: 'Result', underName: true, tone: row => failed(row.outcome === 'failed'), value: row => translate(row.outcome) },
    { label: 'Step', value: row => row.step },
    { label: 'Process', value: row => row.role },
    { label: 'Took', unit: 'ms', emphasis: 'slow', primary: true, sortFirst: true, value: row => row.durationMs },
    { label: 'Error', value: row => row.errorCode },
    { label: 'When', ...moment(row => row.startedAt, locale) },
  ];
}

function sendError({ lastExport, refused }: ObservabilityExportStatus): string | null {
  if (refused !== undefined) return refused;
  const parts = [lastExport?.errorClass, lastExport?.statusCode].filter(part => part !== undefined);
  return parts.length === 0 ? null : parts.join(' ');
}

export function exportColumns({ translate, locale }: ColumnContext): readonly ColumnSpec<ObservabilityExportStatus>[] {
  const sentAt = ({ lastExport }: ObservabilityExportStatus) => (lastExport === null ? 0 : Date.parse(lastExport.at));
  return [
    { label: 'Service', primary: true, value: row => row.providerId },
    { label: 'Export', underName: true, value: row => translate(row.enabled ? 'On' : 'Off') },
    { label: 'Last send', primary: true, tone: row => failed(row.lastExport?.outcome === 'failed'),
      value: row => (row.lastExport === null ? translate('Nothing sent yet') : translate(row.lastExport.outcome === 'ok' ? 'Sent' : 'Failed')) },
    { label: 'When', order: sentAt, value: row => (row.lastExport === null ? null : formatTime({ at: sentAt(row), locale })) },
    { label: 'Sent to', dropOrder: 1, value: row => row.lastExport?.host ?? null },
    { label: 'Error', value: sendError },
    { label: 'Dropped', unit: 'count', emphasis: 'failures', value: row => row.dropped },
  ];
}
