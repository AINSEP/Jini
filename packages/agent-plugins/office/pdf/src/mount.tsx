import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { pdfsHash, type PdfBridge } from '@jini-ai/office/pdf';
import PdfFile from './pdf/PdfFile.js';
import PdfsPage from './pdfs/PdfsPage.js';
import { createPdfBridge, type PdfTransport } from './bridge.js';
import type { DocumentsUi, LibraryBridge } from './ports.js';

export { createPdfBridge, type PdfTransport } from './bridge.js';
export { default as PdfFile } from './pdf/PdfFile.js';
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
  const bridge = pdf ?? (transport && createPdfBridge(transport));
  return render(root, bridge && library && ui && <PdfsPage pdf={bridge} library={library} ui={ui} />);
}

/** One PDF without the Library list: reading, form filling and signing. `signRoute` opens straight on
 * signing. Links to a saved or signed copy go through `ui.openPdfRoute`; without it they set the hash. */
export function mountPdfFile({ root, id, title, signRoute = false, pdf, transport, ui }: {
  root: HTMLElement;
  id: string;
  title?: string | undefined;
  signRoute?: boolean | undefined;
  pdf?: PdfBridge | undefined;
  transport?: PdfTransport | undefined;
  ui?: DocumentsUi | undefined;
}) {
  const bridge = pdf ?? (transport && createPdfBridge(transport));
  return render(root, bridge && ui && <PdfFile ui={ui} id={id} title={title} bridge={bridge} signRoute={signRoute} />);
}

/** Without the host's ports there is nothing to show but why. */
function render(root: HTMLElement, content: ReactNode) {
  const mounted = createRoot(root);
  mounted.render(content || <p role="status" data-code="missing-capability">PDF support is unavailable in this host.</p>);
  return { destroy: () => mounted.unmount() };
}


type PdfMountOptions = Omit<Parameters<typeof mountPdf>[0], 'root'>;
type PdfShellMount = {
  root: HTMLElement;
  route: { view: 'list' | 'viewer' | 'signing'; params?: { id?: string; ref?: string } };
  guardClose?(guard: { unsaved(): boolean; version(): unknown; save(): Promise<unknown> }): () => void;
  open(piece: 'pdf', view: 'list' | 'viewer', params?: { id: string }): Promise<unknown>;
};

export function createPdfPageAdapter(options: PdfMountOptions) {
  return {
    mount({ root, route, open, guardClose }: PdfShellMount) {
      const ui = options.ui && { ...options.ui, ...(guardClose && { guardClose }),
        usePageHash: () => routeHash(route),
        openPdfRoute: (id?: string) => {
          if (id) void open('pdf', 'viewer', { id });
          else void open('pdf', 'list');
        },
      };
      return mountPdf({ ...options, root, ui }).destroy;
    },
  };
}

function routeHash({ view, params }: PdfShellMount['route']) {
  if (view === 'list') return pdfsHash();
  const id = params?.id ?? params?.ref;
  if (!id) throw Object.assign(new Error('Select a PDF to open the viewer.'), { code: 'PDF_RECORD_REQUIRED' });
  return pdfsHash(id) + (view === 'signing' ? '/sign' : '');
}
