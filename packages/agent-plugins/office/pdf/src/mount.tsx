import { createRoot } from 'react-dom/client';
import { pdfsHash, type PdfBridge } from '@jini-ai/office/pdf';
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


type PdfMountOptions = Omit<Parameters<typeof mountPdf>[0], 'root'>;
type PdfShellMount = {
  root: HTMLElement;
  route: { view: 'list' | 'viewer' | 'signing'; params?: { id?: string; ref?: string } };
  open(piece: 'pdf', view: 'list' | 'viewer', params?: { id: string }): Promise<unknown>;
};

export function createPdfPageAdapter(options: PdfMountOptions) {
  return {
    mount({ root, route, open }: PdfShellMount) {
      const ui = options.ui && { ...options.ui,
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
