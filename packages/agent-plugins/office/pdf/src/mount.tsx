import { createRoot } from 'react-dom/client';
import type { PdfBridge } from '@jini-ai/office/pdf';
import PdfsPage from './pdfs/PdfsPage.js';
import { createPdfBridge, type PdfTransport } from './bridge.js';
import type { DocumentsUi, LibraryBridge } from './ports.js';

export { createPdfBridge, type PdfTransport } from './bridge.js';
export { pdfEs } from './pdf/pdf-i18n.js';
export { pdfsEs } from './pdfs/pdfs-i18n.js';
export type { DocumentsUi, LibraryBridge } from './ports.js';

export function mountPdf({ root, pdf, transport, library, ui }: {
  root: HTMLElement;
  pdf?: PdfBridge | undefined;
  transport?: PdfTransport | undefined;
  library?: LibraryBridge | undefined;
  ui?: DocumentsUi | undefined;
}) {
  const mounted = createRoot(root);
  const bridge = pdf ?? (transport && createPdfBridge(transport));
  mounted.render(bridge && library && ui
    ? <PdfsPage pdf={bridge} library={library} ui={ui} />
    : <p role="status" data-code="missing-capability">PDF support is unavailable in this host.</p>);
  return { destroy: () => mounted.unmount() };
}
