import { useEffect, useId, useRef, type MouseEvent } from 'react';
import { closeNativeDialog, openNativeDialog } from '../../utils/native-dialog.js';
import { useT } from '../i18n/context.js';
import { resourceMonitorMessages as copy } from '../i18n/dictionaries/shared-ui.js';
import { ResourceTable, type ResourceProcessRow, type ResourceReading, type ResourceTableProps } from './ResourceTable.js';

export interface ResourceMonitorDialogProps<M extends ResourceReading = ResourceReading, P extends ResourceProcessRow = ResourceProcessRow>
  extends ResourceTableProps<M, P> {
  open: boolean;
  onClose: () => void;
  useTHook?: typeof useT;
}

function isBackdropClick(event: MouseEvent<HTMLDialogElement>) {
  // Clicks on dialog padding have the same target as the backdrop, so also check the box.
  if (event.target !== event.currentTarget) return false;
  const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
}

/** A controlled modal around host-owned process readings and Stop actions. */
export function ResourceMonitorDialog<M extends ResourceReading, P extends ResourceProcessRow>({
  open, onClose, useTHook = useT, ...table
}: ResourceMonitorDialogProps<M, P>) {
  const t = useTHook();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Restore focus after React commits the close, since a commit can restore the element that was focused inside.
  useEffect(() => {
    const dialog = dialogRef.current;
    // Save the original opener once per open transition, even if readings update while open.
    if (!open || !dialog) return;
    const opener = dialog.ownerDocument.activeElement as HTMLElement | null;
    openNativeDialog(dialog);
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      closeNativeDialog(dialog);
      opener?.focus?.({ preventScroll: true });
    };
  }, [open]);

  return <dialog ref={dialogRef} className="jini-resource-monitor" aria-modal="true" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (isBackdropClick(event)) onClose(); }}>
    <header className="jini-resource-monitor__header">
      <button ref={closeRef} type="button" className="jini-resource-monitor__close" onClick={onClose}>{t(copy.close)}</button>
      <h2 className="jini-resource-monitor__title" id={titleId}>{t(copy.title)}</h2>
    </header>
    {table.groups.length ? <div className="jini-resource-monitor__table">
      <ResourceTable {...table} />
    </div> : <p>{t(copy.empty)}</p>}
  </dialog>;
}
