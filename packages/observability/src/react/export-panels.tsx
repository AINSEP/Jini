/** @file Whether recorded figures are being sent out of the app, and how the last send went. */
import type { ObservabilityExportStatus } from '@jini-ai/core/contracts/observability-module';
import { exportColumns } from './columns-system.js';
import { DetailView, Drill } from './drill.js';
import { FailureWhy } from './failure-why.js';
import { RowList, columnContext, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

export function ExportStatus(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(async () => ({ rows: await context.data.readExportStatus!(), truncated: false }), context.scope);
  const opens = state.value?.rows.some(row => row.dropped > 0) ?? false;
  return (
    <Drill<ObservabilityExportStatus>
      list={open => <RowList state={state} context={context} specs={exportColumns(columnContext(context))}
        rowKey={row => row.providerId} text={{ caption: 'Export', empty: 'Export is not set up.' }}
        {...(opens ? { onOpenRow: open } : {})} />}
      detail={(row, close) => <DroppedRecords context={context} row={row} close={close} />}
    />
  );
}

function DroppedRecords({ context, row, close }: { context: Context; row: ObservabilityExportStatus; close: () => void }) {
  const { translate } = context.slots;
  return (
    <DetailView back="Back to the list" title={row.providerId} close={close} translate={translate}>
      {row.dropped === 0 ? <p className="jini-obs-note">{translate('No records were dropped.')}</p>
        : <FailureWhy context={context} subject={{
          kind: translate('Dropped records'), name: row.providerId, failed: row.dropped, failure: row.dropFailure ?? {},
        }} />}
    </DetailView>
  );
}
