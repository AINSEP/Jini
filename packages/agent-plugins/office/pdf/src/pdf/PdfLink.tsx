import type { ComponentPropsWithoutRef } from 'react';
import { pdfsHash } from '@jini-ai/office/pdf';
import type { DocumentsUi } from '../ports.js';

export function PdfLink({ id, ui, ...props }: {
  id: string;
  ui: DocumentsUi;
} & Omit<ComponentPropsWithoutRef<'a'>, 'href' | 'onClick'>) {
  return <a {...props} href={pdfsHash(id)} onClick={(event) => {
    // Preserve native new-tab and modifier gestures when the host owns in-page routing.
    if (!ui.openPdfRoute || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    ui.openPdfRoute(id);
  }} />;
}
