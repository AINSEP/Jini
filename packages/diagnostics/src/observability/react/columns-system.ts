/** @file The columns for jobs, memory, freezes and start-up. */
import type { AppStartupStepRow, FreezeRow, JobRunRow } from '@jini-ai/core/contracts/observability-module';
import { moment, type ColumnContext } from './columns.js';
import type { ColumnSpec } from './model.js';
import type { MemoryRow } from './series.js';

const failed = (bad: boolean) => (bad ? 'problem' as const : undefined);

function jobTone(row: JobRunRow) {
  return row.stuck ? 'warning' as const : failed(row.state === 'failed');
}

/** How long it ran; to nothing when it has not ended. */
function ranMs({ startedAt, endedAt }: JobRunRow): number | null {
  return startedAt === null || endedAt === null ? null : endedAt - startedAt;
}

export function jobColumns({ translate, locale }: ColumnContext): readonly ColumnSpec<JobRunRow>[] {
  return [
    { label: 'Job', primary: true, value: row => row.name },
    { label: 'State', underName: true, tone: jobTone, value: row => (row.stuck ? `${translate('stuck')}, ${translate(row.state)}` : translate(row.state)) },
    { label: 'Queue', value: row => row.queue },
    { label: 'Attempt', unit: 'count', value: row => row.attempt },
    { label: 'Waited', unit: 'ms', measure: 'job', value: row => row.waitedMs },
    { label: 'Ran', unit: 'ms', measure: 'job', emphasis: 'slow', value: ranMs },
    { label: 'Error', value: row => row.errorCode },
    { label: 'When', primary: true, sortFirst: true, ...moment(row => row.at, locale) },
  ];
}

export function memoryColumns({ translate }: ColumnContext): readonly ColumnSpec<MemoryRow>[] {
  const core = translate('Share of one processor core: 100% is one core fully used.');
  return [
    { label: 'Process', primary: true, value: row => row.role },
    { label: 'Memory, typical', unit: 'bytes', measure: 'memory', value: row => row.rssTypical },
    { label: 'Memory, peak', unit: 'bytes', measure: 'memory', emphasis: 'slow', primary: true, sortFirst: true, value: row => row.rssPeak },
    { label: 'JavaScript heap, peak', unit: 'bytes', measure: 'memory', value: row => row.heapPeak },
    { label: 'Processor, typical', unit: 'percent', measure: 'processor', hint: core, value: row => row.cpuTypical },
    { label: 'Processor, peak', unit: 'percent', measure: 'processor', hint: core, value: row => row.cpuPeak },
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
