import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { PDFDocument, PDFFont } from 'pdf-lib';
import { createPdfExporter } from './pdf-export.js';

export type { PdfExportDocument, PdfGraphic, PdfPage, PdfText } from './pdf-export.js';

async function defaultFont(pdf: PDFDocument): Promise<PDFFont> {
  const require = createRequire(import.meta.url);
  const { default: fontkit } = await import('@pdf-lib/fontkit');
  pdf.registerFontkit(fontkit);
  const bytes = await readFile(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
  return pdf.embedFont(bytes, { subset: true });
}

export const pdfExporter = createPdfExporter(defaultFont);

export { PdfEditError, flattenPdf, inspectPdfForm, fillPdfForm, splitPdf, type PdfPageRange } from './pdf-forms.js';
export type { PdfFormValue } from './pdf-form-fields.js';
export { mergePdfs, type PdfMergeInput } from './pdf-merge.js';
export { createTextPdf, type TextPdfInput } from './pdf-text-flow.js';
export { editPdfPages, type PdfPageChange } from './pdf-page-edits.js';
export { findPdfSignatureWidgets, signPdfCopy, type PdfSignInput, type PdfSignatureAppearance, type PdfSigningField } from './pdf-signing.js';
