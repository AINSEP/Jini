import { loadEngine } from '../base/optional-engine.js';
import { readDejaVuFont } from './dejavu-font.js';
import type { PDFDocument, PDFFont } from 'pdf-lib';
import { createPdfExporter } from './pdf-export.js';

export type { PdfExportDocument, PdfGraphic, PdfPage, PdfText } from './pdf-export.js';

async function defaultFont(pdf: PDFDocument): Promise<PDFFont> {
  const { default: fontkit } = await loadEngine(() => import('@pdf-lib/fontkit'), '@pdf-lib/fontkit');
  pdf.registerFontkit(fontkit);
  const bytes = await readDejaVuFont();
  return pdf.embedFont(bytes, { subset: true });
}

export const pdfExporter = createPdfExporter(defaultFont);

export { PdfEditError, flattenPdf, inspectPdfForm, fillPdfForm, splitPdf, type PdfPageRange } from './pdf-forms.js';
export type { PdfFormValue } from './pdf-form-fields.js';
export { mergePdfs, type PdfMergeInput } from './pdf-merge.js';
export { createTextPdf, type TextPdfInput } from './pdf-text-flow.js';
export { editPdfPages, type PdfPageChange } from './pdf-page-edits.js';
export { findPdfSignatureWidgets, signPdfCopy, type PdfSignInput, type PdfSignatureAppearance, type PdfSigningField } from './pdf-signing.js';
