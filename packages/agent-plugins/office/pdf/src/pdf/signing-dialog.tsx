import type { DocumentsUi } from '../ports.js';
import { useEffect, useId, useRef, type ReactNode } from 'react';

export function SigningDialog({ ui, title, close, children, busy = false }: {
  title: string; close: () => void; children: ReactNode; busy?: boolean | undefined;
} & { ui: DocumentsUi }) {
  const { useT, IconButton } = ui;
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="jini-office-sign-dialog" aria-labelledby={id}
    onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}>
    <header className="jini-office-sign-dialog-head"><h3 id={id}>{title}</h3>
      <IconButton icon="close-line" label={t('Close')} onClick={close} disabled={busy} />
    </header>
    {children}
  </dialog>;
}
