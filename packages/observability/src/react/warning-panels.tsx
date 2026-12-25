/** @file Warnings about work that does not stop: the card on the first tab, shown only while one is
 * going on, and the list. The words are fixed; only names the app owns and figures are filled in. */
import type { RunawayCause, RunawayWarningRow } from '@jini-ai/core/contracts/observability-module';
import type { ColumnContext } from './columns.js';
import { columnScale, formatCell, formatShortTime, formatTime, type ColumnSpec } from './model.js';
import { RowList, columnContext, timeQuery, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

const WHAT_TO_DO: Readonly<Record<RunawayCause, string>> = {
  repeat: 'Check what calls it in a loop. If it is meant to repeat, list it as expected.',
  cpu: 'Look at Requests and Jobs for work that does not end.',
  freezes: 'Look at Freezes for what was running.',
  memory: 'Look at Memory. Restarting the app frees it.',
  growth: 'Check what writes to it and whether old rows are removed.',
};

function what({ cause, name, memoryValue }: RunawayWarningRow, translate: (key: string) => string): string {
  if (cause === 'repeat') return `${translate('Repeats without stopping')}: ${name ?? ''}`;
  if (cause === 'growth') return `${translate('Storage keeps growing')}: ${name ?? ''}`;
  if (cause === 'cpu') return translate('Processor stays busy');
  if (cause === 'freezes') return translate('Keeps freezing');
  return translate(memoryValue === 'added' || memoryValue === 'heap_added' ? 'Memory keeps growing' : 'Memory is high');
}

/** What a memory figure measures. A value from a newer version reads as memory in use. */
function memoryMeasure(memoryValue: RunawayWarningRow['memoryValue']): string {
  if (memoryValue === 'heap_added') return 'JavaScript memory added in an hour';
  return memoryValue === 'added' ? 'added in an hour' : 'in use';
}

function seen({ cause, value, memoryValue }: RunawayWarningRow, { translate, locale }: ColumnContext): string | null {
  if (value === null) return null;
  const number = (figure: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(figure);
  if (cause === 'repeat') return `${number(value)} ${translate('calls a second')}`;
  if (cause === 'cpu') return `${number(value)} ${translate('processor cores')}`;
  if (cause === 'freezes') return `${number(value)} ${translate('freezes in an hour')}`;
  const scale = columnScale({ unit: 'bytes', values: [value] });
  const size = `${formatCell({ value, scale, locale })} ${scale.suffix}`;
  if (cause === 'growth') return `${size} ${translate('added')}`;
  return `${size} ${translate(memoryMeasure(memoryValue))}`;
}

export function warningColumns(context: ColumnContext): readonly ColumnSpec<RunawayWarningRow>[] {
  const { translate, locale } = context;
  return [
    { label: 'Warning', primary: true, value: row => what(row, translate) },
    { label: 'State', underName: true, tone: row => (row.state === 'ongoing' ? 'warning' as const : undefined),
      value: row => translate(row.state === 'ongoing' ? 'Going on' : 'Over') },
    { label: 'Seen', primary: true, value: row => seen(row, context) },
    { label: 'Began', sortFirst: true, order: row => row.since ?? 0,
      value: row => (row.since === null ? null : formatTime({ at: row.since, locale })),
      short: row => (row.since === null ? '' : formatShortTime({ at: row.since, now: Date.now(), locale })) },
    { label: 'Lasted', unit: 'ms', measure: 'job', dropOrder: 2,
      value: row => (row.state === 'ended' && row.since !== null ? row.at - row.since : null) },
    { label: 'Process', value: row => row.role },
    { label: 'What to do', dropOrder: 1, value: row => translate(WHAT_TO_DO[row.cause]) },
  ];
}

export function Warnings(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(() => context.data.readWarnings!(timeQuery(context.scope)), context.scope);
  return <RowList state={state} context={context} specs={warningColumns(columnContext(context))}
    rowKey={row => `${row.role}/${row.cause}/${row.callKind}/${row.name}/${row.since}/${row.at}`}
    text={{ caption: 'Warnings', empty: 'Nothing has kept running or growing in this time range.' }} />;
}

/** Absent unless a warning is still going on; a read that fails is shown by the list, not here. */
export function WarningCard(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const { translate, Card } = context.slots;
  const { value } = useReadHook(() => context.data.readWarnings!(timeQuery(context.scope)), context.scope);
  const ongoing = value?.rows.filter(row => row.state === 'ongoing').length ?? 0;
  if (ongoing === 0) return null;
  return <Card title={translate('Warnings')} figure={{ value: ongoing, unit: 'count' }} tone="warning"
    note={translate('Work that does not stop. See Resources.')} />;
}
