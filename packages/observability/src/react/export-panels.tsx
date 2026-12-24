/** @file Whether recorded figures are being sent out of the app, and how the last send went. */
import type { ObservabilityExportStatus } from '@jini-ai/core/contracts/observability-module';
import { exportColumns } from './columns-system.js';
import { RowList, columnContext, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

export function ExportStatus(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(async () => ({ rows: await context.data.readExportStatus!(), truncated: false }), context.scope);
  return <RowList<ObservabilityExportStatus> state={state} context={context} specs={exportColumns(columnContext(context))}
    rowKey={row => row.providerId} text={{ caption: 'Export', empty: 'Export is not set up.' }} />;
}
