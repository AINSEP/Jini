/** @file The columns for single AI runs, server logs and missing tools. */
import type { AiRunRow, ObservabilityToolGap } from '@jini-ai/core/contracts/observability-module';
import type { ServerLogEntry } from '@jini-ai/core/contracts/site/platform-server-logs';
import { moment, type ColumnContext } from './columns.js';
import type { ColumnSpec } from './model.js';

export const runName = (row: AiRunRow) => row.model ?? row.agentId;

/** `null` when the run ended with no outcome recorded. */
export function runResult(row: AiRunRow, translate: ColumnContext['translate']): string | null {
  if (row.outcome === 'succeeded' && (row.toolErrors ?? 0) > 0) {
    return [translate(row.outcome), translate('Failed tool calls')].join(' · ');
  }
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
    { label: 'First text', unit: 'ms', measure: 'run', dropOrder: 4, value: row => row.firstReplyMs },
    { label: 'Wait', unit: 'ms', measure: 'run', dropOrder: 3, value: row => row.waitedMs },
    { label: 'Tool calls', unit: 'count', dropOrder: 2, value: row => row.toolCalls },
    { label: 'Failed tool calls', unit: 'count', emphasis: 'failures', dropOrder: 5, value: row => row.toolErrors },
    { label: 'When', primary: true, sortFirst: true, ...moment(row => row.startedAt, locale) },
  ];
}

/** `seq` starts at 1 again with the process, so the time is part of which line this is. */
export const logLineKey = ({ source, seq, at }: ServerLogEntry) => `${source}:${seq}:${at}`;

export function serverLogColumns({ translate, locale }: ColumnContext): readonly ColumnSpec<ServerLogEntry>[] {
  return [
    { label: 'Message', primary: true, value: row => row.message },
    { label: 'Level', underName: true, tone: row => LEVEL_TONES.get(row.level), value: row => translate(row.level) },
    { label: 'Process', dropOrder: 1, value: row => row.source },
    { label: 'When', primary: true, sortFirst: true, ...moment(row => Date.parse(row.at), locale) },
  ];
}

const LEVEL_TONES: ReadonlyMap<string, 'warning' | 'problem'> = new Map([['warn', 'warning'], ['error', 'problem']]);

/** The agent's own explanation says more than the summary, when it gave one. */
export function toolGapColumns({ translate, locale }: ColumnContext): readonly ColumnSpec<ObservabilityToolGap>[] {
  return [
    { label: 'What was missing', primary: true, value: row => row.gapLine ?? row.summary },
    { label: 'Used instead', underName: true, value: row => row.toolUsed },
    { label: 'Kind', underName: true, value: row => translate(row.type === 'tool_gap' ? 'No tool for it' : 'Used a built-in tool') },
    { label: 'Provider', dropOrder: 1, value: row => row.provider },
    { label: 'When', primary: true, sortFirst: true, ...moment(row => Date.parse(row.at), locale) },
  ];
}
