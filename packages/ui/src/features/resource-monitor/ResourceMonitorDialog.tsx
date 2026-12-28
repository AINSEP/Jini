import { useEffect, useId, useRef, type MouseEvent, type ReactNode } from 'react';
import type { DataAttributes } from '../../utils/data-attributes.js';
import { closeNativeDialog, openNativeDialog } from '../../utils/native-dialog.js';
import { useT } from '../i18n/context.js';
import { resourceMonitorMessages as copy } from '../i18n/dictionaries/shared-ui.js';
import { ResourceTable, type ResourceProcessRow, type ResourceReading, type ResourceTableProps } from './ResourceTable.js';

export interface ResourceMonitorDialogProps<M extends ResourceReading = ResourceReading, P extends ResourceProcessRow = ResourceProcessRow>
  extends ResourceTableProps<M, P> {
  open: boolean;
  onClose: () => void;
  useTHook?: typeof useT;
  /** The host's total, shown below the table (or below the empty message). */
  total?: ReactNode;
  /** The host's notes, shown last, also when there are no groups. */
  notes?: ReactNode;
  /** Replaces the built-in heading, which is also the dialog's accessible name. */
  title?: string;
  /** `data-*` attributes for the `<dialog>` element. */
  dataAttributes?: DataAttributes;
}

function isBackdropClick(event: MouseEvent<HTMLDialogElement>) {
  // Clicks on dialog padding have the same target as the backdrop, so also check the box.
  if (event.target !== event.currentTarget) return false;
  const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
}

/** Keeps a numeric zero, and draws no wrapper for the values React renders as nothing. */
function hasContent(content: ReactNode) {
  return content != null && typeof content !== 'boolean' && content !== '';
}

/** A controlled modal around host-owned process readings and Stop actions. */
export function ResourceMonitorDialog<M extends ResourceReading, P extends ResourceProcessRow>({
  open, onClose, useTHook = useT, total, notes, title, dataAttributes, ...table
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

  return <dialog {...dataAttributes} ref={dialogRef} className="jini-resource-monitor" aria-modal="true" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (isBackdropClick(event)) onClose(); }}>
    <header className="jini-resource-monitor__header">
      <button ref={closeRef} type="button" className="jini-resource-monitor__close" onClick={onClose}>{t(copy.close)}</button>
      <h2 className="jini-resource-monitor__title" id={titleId}>{title ?? t(copy.title)}</h2>
    </header>
    {table.groups.length ? <div className="jini-resource-monitor__table">
      <ResourceTable {...table} />
    </div> : <p>{t(copy.empty)}</p>}
    {hasContent(total) && <div className="jini-resource-monitor__total">{total}</div>}
    {hasContent(notes) && <div className="jini-resource-monitor__notes">{notes}</div>}
  </dialog>;
}
