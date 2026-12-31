import type { ProductUsageRow } from '@jini-ai/core/contracts/observability-module';
import { moment } from './columns.js';
import type { ColumnSpec } from './model.js';
import { RowList, timeQuery, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

export function ProductUsage(context: Context & ReadHooked) {
  const { useReadHook = useRead, locale, scope, data } = context;
  const state = useReadHook(() => data.readProductUsage!(timeQuery(scope)), scope);
  const specs: readonly ColumnSpec<ProductUsageRow>[] = [
    { label: 'Event', primary: true, value: row => row.name },
    { label: 'Count', primary: true, sortFirst: true, value: row => row.count },
    { label: 'First seen', ...moment<ProductUsageRow>(row => row.firstSeenAt, locale) },
    { label: 'Last seen', ...moment<ProductUsageRow>(row => row.lastSeenAt, locale) },
  ];
  return <RowList state={state} specs={specs} context={context} rowKey={row => row.name}
    text={{ caption: 'Product events', empty: 'No product events in this time range.', recording: {
      on: 'Local product usage recording is on.', off: 'Local product usage recording is off.',
    } }} />;
}
