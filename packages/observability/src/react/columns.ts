/** @file The columns of the AI, errors and timing tables. P50, P95 and P99 are shown as typical, slow
 * and slowest 1%, with the percentile in the heading's tooltip. */
import type { AiTotalsRow, ErrorGroupRow, ErrorLocation, ProcessCrashRow } from '@jini-ai/core/contracts/observability-module';
import type { TraceTimingRow } from '@jini-ai/core/contracts/observability';
import type { Translate } from '@jini-ai/core/text';
import { errorName, readableName, type ErrorTitle } from './error-title.js';
import { ENOUGH_SAMPLES, costInUsd, formatShortTime, formatTime, type ColumnSpec } from './model.js';

export interface ColumnContext {
  readonly translate: Translate;
  readonly locale?: string | undefined;
  readonly errorTitle?: ErrorTitle | undefined;
}

const modelName = (row: AiTotalsRow) => row.model ?? row.agentId;

/** A slow-end figure, left out when there are too few samples for it to mean anything. */
export function slowEnd<Row>(
  { samples, figure }: { samples: (row: Row) => number; figure: (row: Row) => number | null }, translate: Translate,
): Pick<ColumnSpec<Row>, 'value' | 'muted'> {
  const tooFew = (row: Row) => samples(row) < ENOUGH_SAMPLES;
  return {
    // A dash, with the reason in its tooltip.
    value: row => (tooFew(row) ? null : figure(row)),
    muted: row => (tooFew(row) ? translate(`At least ${ENOUGH_SAMPLES} samples are needed.`) : undefined),
  };
}

/** A time: short on a narrow screen, ordered by the moment itself. */
export function moment<Row>(at: (row: Row) => number, locale: string | undefined): Pick<ColumnSpec<Row>, 'value' | 'order' | 'short'> {
  return {
    value: row => formatTime({ at: at(row), locale }),
    order: at,
    short: row => formatShortTime({ at: at(row), now: Date.now(), locale }),
  };
}

export function aiModelColumns(
  { translate, locale }: ColumnContext, rows: readonly AiTotalsRow[] = [],
): readonly ColumnSpec<AiTotalsRow>[] {
  const runs = (row: AiTotalsRow) => row.runs;
  // Readers that omit the cost field have nothing for a cost column to show.
  const costs: ColumnSpec<AiTotalsRow>[] = rows.some(row => row.costUsd !== undefined)
    ? [{ label: 'Known cost', dropOrder: 5, value: row => costInUsd(row.costUsd, locale), order: row => row.costUsd ?? Number.NEGATIVE_INFINITY }]
    : [];
  return [
    { label: 'Model', primary: true, value: modelName },
    { label: 'Agent', underName: true, dropOrder: 2, value: row => row.agentId },
    { label: 'Runs', unit: 'count', value: runs },
    { label: 'Failed', unit: 'count', emphasis: 'failures', value: row => row.failedRuns },
    { label: 'First text, typical', unit: 'ms', hint: 'P50', measure: 'first-reply', value: row => row.firstReplyP50Ms },
    { label: 'First text, slow', unit: 'ms', hint: 'P95', measure: 'first-reply', emphasis: 'slow', primary: true, sortFirst: true,
      ...slowEnd({ samples: (row: AiTotalsRow) => row.firstReplySamples ?? 0, figure: row => row.firstReplyP95Ms }, translate) },
    { label: 'Wait, typical', unit: 'ms', hint: 'P50', measure: 'wait', dropOrder: 3, value: row => row.waitedP50Ms },
    { label: 'Wait, slow', unit: 'ms', hint: 'P95', measure: 'wait', emphasis: 'slow', dropOrder: 4,
      ...slowEnd({ samples: (row: AiTotalsRow) => row.waitedSamples ?? 0, figure: row => row.waitedP95Ms }, translate) },
    { label: 'Retries', unit: 'count', dropOrder: 1, value: row => row.retries },
    ...costs,
  ];
}

/** What the rows of a timing table are, and what one of them counts. */
export interface TimingWords {
  readonly name: string;
  readonly count: string;
}

export function timingColumns({ translate }: ColumnContext, words: TimingWords): readonly ColumnSpec<TraceTimingRow>[] {
  const calls = (row: TraceTimingRow) => row.count;
  return [
    { label: words.name, primary: true, value: row => row.name },
    { label: words.count, unit: 'count', value: calls },
    { label: 'Failed', unit: 'count', emphasis: 'failures', value: row => row.failed },
    { label: 'Typical', unit: 'ms', hint: 'P50', measure: 'call', dropOrder: 2, value: row => row.p50Ms },
    { label: 'Slow', unit: 'ms', hint: 'P95', measure: 'call', emphasis: 'slow', primary: true, sortFirst: true,
      ...slowEnd({ samples: calls, figure: row => row.p95Ms }, translate) },
    { label: 'Slowest 1%', unit: 'ms', hint: 'P99', measure: 'call', dropOrder: 1, ...slowEnd({ samples: calls, figure: row => row.p99Ms }, translate) },
    { label: 'Total time', unit: 'ms', dropOrder: 3, value: row => row.totalMs },
  ];
}

export const KIND_WORDS: ReadonlyMap<string, string> = new Map([
  ['http.request', 'Server request'], ['db.query', 'Database query'], ['http.outbound', 'Outside service'],
  ['tool_call', 'Tool call'], ['turn', 'AI turn'], ['run', 'AI run'], ['agent.run', 'AI run'], ['startup', 'Start-up step'],
]);

export function slowestColumns({ translate }: ColumnContext): readonly ColumnSpec<TraceTimingRow>[] {
  const calls = (row: TraceTimingRow) => row.count;
  // Routes, statements and addresses hold dots of their own, so only stage names are reworded.
  const stage = (row: TraceTimingRow) => !['http.request', 'db.query', 'http.outbound'].includes(row.kind);
  return [
    { label: 'Name', primary: true, value: row => (stage(row) ? readableName(row.name) : row.name), raw: row => row.name },
    { label: 'Kind', underName: true, value: row => translate(KIND_WORDS.get(row.kind) ?? row.kind) },
    { label: 'Calls', unit: 'count', value: calls },
    { label: 'Failed', unit: 'count', emphasis: 'failures', value: row => row.failed },
    { label: 'Typical', unit: 'ms', hint: 'P50', measure: 'call', value: row => row.p50Ms },
    { label: 'Slow', unit: 'ms', hint: 'P95', measure: 'call', emphasis: 'slow', primary: true, sortFirst: true,
      ...slowEnd({ samples: calls, figure: row => row.p95Ms }, translate) },
  ];
}

export function tokenColumns(): readonly ColumnSpec<AiTotalsRow>[] {
  return [
    { label: 'Model', primary: true, value: modelName },
    { label: 'Agent', underName: true, value: row => row.agentId },
    { label: 'Input', unit: 'count', primary: true, sortFirst: true, value: row => row.usage.inputTokens },
    { label: 'Output', unit: 'count', value: row => row.usage.outputTokens },
    { label: 'Read from cache', unit: 'count', dropOrder: 3, value: row => row.usage.cacheReadTokens },
    { label: 'Written to cache', unit: 'count', dropOrder: 2, value: row => row.usage.cacheWriteTokens },
    { label: 'Reasoning', unit: 'count', dropOrder: 1, value: row => row.usage.reasoningTokens },
  ];
}

export function place(location: ErrorLocation | null | undefined): string | null {
  if (!location) return null;
  return location.line === null ? location.file : `${location.file}:${location.line}`;
}

export function titleOf(type: string, message: string | null): string {
  return message === null ? type : `${type}: ${message}`;
}

const seenAt = ({ firstSeenAt, lastSeenAt }: ErrorGroupRow, locale: string | undefined) => {
  const last = formatTime({ at: lastSeenAt, locale });
  return firstSeenAt === lastSeenAt ? last : `${formatTime({ at: firstSeenAt, locale })} \u2013 ${last}`;
};

/** `origin` adds where the error came from, for a list that mixes several. */
export function errorColumns(
  { locale, errorTitle }: ColumnContext, { origin = false }: { origin?: boolean } = {},
): readonly ColumnSpec<ErrorGroupRow>[] {
  const from: ColumnSpec<ErrorGroupRow> = { label: 'From', dropOrder: 3, value: row => row.origin };
  return [
    { label: 'Error', primary: true, value: row => titleOf(errorName(row.type, errorTitle), row.message),
      raw: row => titleOf(row.type, row.message) },
    { label: 'Where', dropOrder: 4, value: row => place(row.location) },
    ...(origin ? [from] : []),
    { label: 'Version', dropOrder: 2, value: row => row.versions[0]?.appVersion ?? null },
    { label: 'Times', unit: 'count', dropOrder: 5, value: row => row.count },
    // First and last time in one column, ordered by the last.
    { label: 'Seen', primary: true, sortFirst: true, value: row => seenAt(row, locale), order: row => row.lastSeenAt,
      short: row => formatShortTime({ at: row.lastSeenAt, now: Date.now(), locale }) },
  ];
}

/** The reason the store gives a launch that never recorded a stop. */
export const ENDED_UNEXPECTEDLY = 'ended_unexpectedly';

export function crashColumns({ translate, locale, errorTitle }: ColumnContext): readonly ColumnSpec<ProcessCrashRow>[] {
  return [
    { label: 'Reason', primary: true,
      value: row => (row.reason === ENDED_UNEXPECTEDLY ? translate('Ended unexpectedly') : row.reason ?? translate('not known')) },
    { label: 'Process', dropOrder: 3, value: row => row.role },
    { label: 'Error', value: row => (row.errorType === null ? null : titleOf(errorName(row.errorType, errorTitle), row.message)),
      raw: row => (row.errorType === null ? '' : titleOf(row.errorType, row.message)) },
    { label: 'Where', dropOrder: 4, value: row => place(row.locations[0]) },
    { label: 'Last operation', dropOrder: 1, value: row => row.lastOperation ?? null },
    { label: 'Version', dropOrder: 2, value: row => row.appVersion },
    { label: 'Computer', dropOrder: 5, value: row => row.computerModel ?? null },
    { label: 'When', primary: true, sortFirst: true, ...moment(row => row.at, locale) },
  ];
}
