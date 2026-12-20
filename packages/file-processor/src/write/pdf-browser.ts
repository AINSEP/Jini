import type { FileExporter } from '../base/contracts.js';
import { loadEngine } from '../base/optional-engine.js';
import type { PdfExportDocument, PdfPage } from './pdf-export.js';

export type { PdfExportDocument, PdfGraphic, PdfPage, PdfText } from './pdf-export.js';

/** Write PDF pages using supplied font bytes or built-in Helvetica. */
export const pdfExporter: FileExporter<readonly PdfPage[] | PdfExportDocument> = {
  types: ['application/pdf'],
  async write(...args) {
    const { createPdfExporter } = await loadEngine(() => import('./pdf-export.js'), 'pdf-lib');
    const { StandardFonts } = await loadEngine(() => import('pdf-lib'), 'pdf-lib');
    return createPdfExporter(pdf => pdf.embedFont(StandardFonts.Helvetica)).write(...args);
  },
};
