/** @file The columns of the AI and errors tables. P50, P95 and P99 are shown as typical, slow and
 * slowest 1%, with the percentile in the heading's tooltip. */
import type { AiTotalsRow, ErrorGroupRow, ErrorLocation, ProcessCrashRow } from '@jini-ai/core/contracts/observability-module';
import type { TraceTimingRow } from '@jini-ai/core/contracts/observability';
import type { Translate } from '@jini-ai/core/text/dictionary-translator';
import { ENOUGH_SAMPLES, formatTime, type ColumnSpec } from './model.js';

export interface ColumnContext {
  readonly translate: Translate;
  readonly locale?: string | undefined;
}

const modelName = (row: AiTotalsRow) => row.model ?? row.agentId;

export function aiModelColumns({ translate }: ColumnContext): readonly ColumnSpec<AiTotalsRow>[] {
  const slow = (value: (row: AiTotalsRow) => number | null) => (row: AiTotalsRow) =>
    (row.runs < ENOUGH_SAMPLES ? translate('too few to tell') : value(row));
  return [
    { label: 'Model', primary: true, value: modelName },
    { label: 'Agent', value: row => row.agentId },
    { label: 'Runs', unit: 'count', value: row => row.runs },
    { label: 'Failed', unit: 'count', emphasis: 'failures', value: row => row.failedRuns },
    { label: 'First reply, typical', unit: 'ms', hint: 'P50', primary: true, value: row => row.firstReplyP50Ms },
    { label: 'First reply, slow', unit: 'ms', hint: 'P95', emphasis: 'slow', value: slow(row => row.firstReplyP95Ms) },
    { label: 'Wait, typical', unit: 'ms', hint: 'P50', value: row => row.waitedP50Ms },
    { label: 'Wait, slow', unit: 'ms', hint: 'P95', emphasis: 'slow', value: slow(row => row.waitedP95Ms) },
    { label: 'Retries', unit: 'count', value: row => row.retries },
  ];
}

export function toolColumns({ translate }: ColumnContext): readonly ColumnSpec<TraceTimingRow>[] {
  const slow = (value: (row: TraceTimingRow) => number) => (row: TraceTimingRow) =>
    (row.count < ENOUGH_SAMPLES ? translate('too few to tell') : value(row));
  return [
    { label: 'Tool', primary: true, value: row => row.name },
    { label: 'Calls', unit: 'count', value: row => row.count },
    { label: 'Failed', unit: 'count', emphasis: 'failures', value: row => row.failed },
    { label: 'Typical', unit: 'ms', hint: 'P50', primary: true, value: row => row.p50Ms },
    { label: 'Slow', unit: 'ms', hint: 'P95', emphasis: 'slow', value: slow(row => row.p95Ms) },
    { label: 'Slowest 1%', unit: 'ms', hint: 'P99', value: slow(row => row.p99Ms) },
    { label: 'Total time', unit: 'ms', value: row => row.totalMs },
  ];
}

export function tokenColumns(): readonly ColumnSpec<AiTotalsRow>[] {
  return [
    { label: 'Model', primary: true, value: modelName },
    { label: 'Agent', value: row => row.agentId },
    { label: 'Input', unit: 'count', primary: true, value: row => row.usage.inputTokens },
    { label: 'Output', unit: 'count', value: row => row.usage.outputTokens },
    { label: 'Read from cache', unit: 'count', value: row => row.usage.cacheReadTokens },
    { label: 'Written to cache', unit: 'count', value: row => row.usage.cacheWriteTokens },
    { label: 'Reasoning', unit: 'count', value: row => row.usage.reasoningTokens },
  ];
}

function place(location: ErrorLocation | null | undefined): string | null {
  if (!location) return null;
  return location.line === null ? location.file : `${location.file}:${location.line}`;
}

function titleOf(type: string, message: string | null): string {
  return message === null ? type : `${type}: ${message}`;
}

/** `origin` adds where the error came from, for a list that mixes several. */
export function errorColumns({ locale }: ColumnContext, { origin = false }: { origin?: boolean } = {}): readonly ColumnSpec<ErrorGroupRow>[] {
  const from: ColumnSpec<ErrorGroupRow> = { label: 'From', value: row => row.origin };
  return [
    { label: 'Error', primary: true, value: row => titleOf(row.type, row.message) },
    { label: 'Where', value: row => place(row.location) },
    ...(origin ? [from] : []),
    { label: 'Version', value: row => row.versions[0]?.appVersion ?? null },
    { label: 'Times', unit: 'count', value: row => row.count },
    { label: 'First seen', value: row => formatTime({ at: row.firstSeenAt, locale }), order: row => row.firstSeenAt },
    { label: 'Last seen', primary: true, value: row => formatTime({ at: row.lastSeenAt, locale }), order: row => row.lastSeenAt },
  ];
}

export function crashColumns({ translate, locale }: ColumnContext): readonly ColumnSpec<ProcessCrashRow>[] {
  return [
    { label: 'Reason', primary: true, value: row => row.reason ?? translate('not known') },
    { label: 'Process', value: row => row.role },
    { label: 'Error', value: row => (row.errorType === null ? null : titleOf(row.errorType, row.message)) },
    { label: 'Where', value: row => place(row.locations[0]) },
    { label: 'Last operation', value: row => row.lastOperation ?? null },
    { label: 'Version', value: row => row.appVersion },
    { label: 'When', primary: true, value: row => formatTime({ at: row.at, locale }), order: row => row.at },
  ];
}
