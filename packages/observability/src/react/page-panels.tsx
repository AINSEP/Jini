/** @file The app's own pages: how fast each one showed and reacted. */
import type { PagePaintRow } from '@jini-ai/core/contracts/observability-module';
import { moment } from './columns.js';
import { pageColumns } from './columns-system.js';
import type { ColumnSpec } from './model.js';
import { RowList, columnContext, timeQuery, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

export function Pages(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(() => context.data.readPagePaintTotals!(timeQuery(context.scope)), context.scope);
  return <RowList state={state} context={context} specs={pageColumns(columnContext(context))} rowKey={row => row.page}
    text={{ caption: 'Page speed', empty: 'No page views in this time range.' }} />;
}

export function PageViews(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(() => context.data.readPagePaints!(timeQuery(context.scope)), context.scope);
  const { locale } = columnContext(context);
  const specs: readonly ColumnSpec<PagePaintRow>[] = [
    { label: 'Page', primary: true, value: row => row.page },
    { label: 'Time', ...moment(row => row.at, locale) },
    { label: 'First content', unit: 'ms', value: row => row.firstContentMs },
    { label: 'Largest content', unit: 'ms', emphasis: 'slow', sortFirst: true, value: row => row.largestContentMs },
    { label: 'Machine load', hint: 'One-minute load average', value: row => row.machineLoad1 ?? null },
  ];
  return <RowList state={state} context={context} specs={specs}
    text={{ caption: 'Page views and machine load', empty: 'No page views in this time range.' }} />;
}
