import type { DocumentsUi } from './ports.js';
import { useEffect, useRef, type KeyboardEventHandler, type ReactNode } from 'react';

export function SlideModal({ ui, title, onClose, children, onKeyDown, className = '', closeButton = true, closeDisabled }: {
  title: string; onClose: () => void; children: ReactNode; className?: string;
  onKeyDown?: KeyboardEventHandler<HTMLDialogElement>;
  /** False when the content draws its own way out. */
  closeButton?: boolean;
  closeDisabled?: boolean;
} & { ui: DocumentsUi }) {
  const { useT, DialogX } = ui;
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.showModal();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  return <dialog ref={dialog} aria-label={title} className={`jini-office-slide-modal ${className}`} onClose={onClose}
    onCancel={(event) => {
      // Escape otherwise closes the native dialog while a mutation is still in flight.
      if (closeDisabled) event.preventDefault();
    }}
    onKeyDown={(event) => {
      if (event.key === 'Escape') event.stopPropagation();
      onKeyDown?.(event);
    }}>
    {children}
    {/* Last in the DOM so opening focuses the content; CSS puts it in the top corner. */}
    {closeButton && <div className="jini-office-slide-modal-close">
      <DialogX onClose={onClose} label={t('Close')} disabled={closeDisabled ?? false} />
    </div>}
  </dialog>;
}
