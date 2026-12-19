import { StandardFonts } from 'pdf-lib';
import { createPdfExporter } from './pdf-export.js';

export type { PdfExportDocument, PdfGraphic, PdfPage, PdfText } from './pdf-export.js';

/** Write PDF pages using supplied font bytes or built-in Helvetica. */
export const pdfExporter = createPdfExporter(pdf => pdf.embedFont(StandardFonts.Helvetica));
