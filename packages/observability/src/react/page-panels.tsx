/** @file The app's own pages: how fast each one showed and reacted. */
import { pageColumns } from './columns-system.js';
import { RowList, columnContext, timeQuery, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

export function Pages(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(() => context.data.readPagePaintTotals!(timeQuery(context.scope)), context.scope);
  return <RowList state={state} context={context} specs={pageColumns(columnContext(context))} rowKey={row => row.page}
    text={{ caption: 'Page speed', empty: 'No page views in this time range.' }} />;
}
