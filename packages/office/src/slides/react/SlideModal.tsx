import type { DocumentsUi } from './ports.js';
import { useEffect, useRef, type KeyboardEventHandler, type ReactNode } from 'react';

export function SlideModal({ ui, title, onClose, children, onKeyDown, className = '' }: {
  title: string; onClose: () => void; children: ReactNode; className?: string;
  onKeyDown?: KeyboardEventHandler<HTMLDialogElement>;
} & { ui: DocumentsUi }) {
  const { DialogX } = ui;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.showModal();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  return <dialog ref={dialog} aria-label={title} className={`jini-office-slide-modal ${className}`} onClose={onClose}
    onKeyDown={(event) => {
      if (event.key === 'Escape') event.stopPropagation();
      onKeyDown?.(event);
    }}>
    <DialogX onClose={onClose} />
    {children}
  </dialog>;
}
