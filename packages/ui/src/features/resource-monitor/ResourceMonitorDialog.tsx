import { Dialog } from '@jini-ai/ui-kit/react';
import { useT } from '../i18n/context.js';
import { resourceMonitorMessages as copy } from '../i18n/dictionaries/shared-ui.js';
import { ResourceTable, type ResourceProcessRow, type ResourceReading, type ResourceTableProps } from './ResourceTable.js';

export interface ResourceMonitorDialogProps<M extends ResourceReading = ResourceReading, P extends ResourceProcessRow = ResourceProcessRow>
  extends ResourceTableProps<M, P> {
  open: boolean;
  onClose: () => void;
  useTHook?: typeof useT;
}

/** A controlled modal around host-owned process readings and Stop actions. */
export function ResourceMonitorDialog<M extends ResourceReading, P extends ResourceProcessRow>({
  open, onClose, useTHook = useT, ...table
}: ResourceMonitorDialogProps<M, P>) {
  const t = useTHook();
  return <Dialog className="jini-resource-monitor" open={open} onClose={onClose}
    title={t(copy.title)} closeLabel={t(copy.close)}>
    {table.groups.length ? <div className="jini-resource-monitor__table">
      <ResourceTable {...table} />
    </div> : <p>{t(copy.empty)}</p>}
  </Dialog>;
}
