/** @file The columns for single AI runs. */
import type { AiRunRow } from '@jini-ai/core/contracts/observability-module';
import { moment, type ColumnContext } from './columns.js';
import type { ColumnSpec } from './model.js';

export const runName = (row: AiRunRow) => row.model ?? row.agentId;

/** `null` when the run ended with no outcome recorded. */
export function runResult(row: AiRunRow, translate: ColumnContext['translate']): string | null {
  if (row.outcome !== null) return translate(row.outcome);
  return row.endedAt === null ? translate('not finished') : null;
}

export const runTook = (row: AiRunRow) => (row.endedAt === null ? null : row.endedAt - row.startedAt);

export function aiRunColumns({ translate, locale }: ColumnContext): readonly ColumnSpec<AiRunRow>[] {
  return [
    { label: 'Model', primary: true, value: runName },
    { label: 'Agent', underName: true, dropOrder: 1, value: row => row.agentId },
    { label: 'Result', underName: true, tone: row => (row.outcome === 'failed' ? 'problem' as const : undefined),
      value: row => runResult(row, translate) },
    { label: 'Took', unit: 'ms', measure: 'run', emphasis: 'slow', value: runTook },
    { label: 'First reply', unit: 'ms', measure: 'run', dropOrder: 4, value: row => row.firstReplyMs },
    { label: 'Wait', unit: 'ms', measure: 'run', dropOrder: 3, value: row => row.waitedMs },
    { label: 'Tool calls', unit: 'count', dropOrder: 2, value: row => row.toolCalls },
    { label: 'Failed tool calls', unit: 'count', emphasis: 'failures', dropOrder: 5, value: row => row.toolErrors },
    { label: 'When', primary: true, sortFirst: true, ...moment(row => row.startedAt, locale) },
  ];
}
