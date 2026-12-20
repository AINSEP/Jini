import { loadEngine } from '../base/optional-engine.js';
import type * as Engine from './pdf-engine.js';

export type { PdfExportDocument, PdfGraphic, PdfPage, PdfText, PdfPageRange, PdfFormValue, PdfMergeInput, TextPdfInput, PdfPageChange, PdfSignInput, PdfSignatureAppearance, PdfSigningField } from './pdf-engine.js';
export { PdfEditError } from './pdf-edit-error.js';
const load = () => loadEngine(() => import('./pdf-engine.js'), 'pdf-lib');

export async function flattenPdf(...args: Parameters<typeof Engine.flattenPdf>): ReturnType<typeof Engine.flattenPdf> {
  return (await load()).flattenPdf(...args);
}

export async function inspectPdfForm(...args: Parameters<typeof Engine.inspectPdfForm>): ReturnType<typeof Engine.inspectPdfForm> {
  return (await load()).inspectPdfForm(...args);
}

export async function fillPdfForm(...args: Parameters<typeof Engine.fillPdfForm>): ReturnType<typeof Engine.fillPdfForm> {
  return (await load()).fillPdfForm(...args);
}

export async function splitPdf(...args: Parameters<typeof Engine.splitPdf>): ReturnType<typeof Engine.splitPdf> {
  return (await load()).splitPdf(...args);
}

export async function mergePdfs(...args: Parameters<typeof Engine.mergePdfs>): ReturnType<typeof Engine.mergePdfs> {
  return (await load()).mergePdfs(...args);
}

export async function createTextPdf(...args: Parameters<typeof Engine.createTextPdf>): ReturnType<typeof Engine.createTextPdf> {
  return (await load()).createTextPdf(...args);
}

export async function editPdfPages(...args: Parameters<typeof Engine.editPdfPages>): ReturnType<typeof Engine.editPdfPages> {
  return (await load()).editPdfPages(...args);
}

export async function findPdfSignatureWidgets(...args: Parameters<typeof Engine.findPdfSignatureWidgets>): ReturnType<typeof Engine.findPdfSignatureWidgets> {
  return (await load()).findPdfSignatureWidgets(...args);
}

export async function signPdfCopy(...args: Parameters<typeof Engine.signPdfCopy>): ReturnType<typeof Engine.signPdfCopy> {
  return (await load()).signPdfCopy(...args);
}

export const pdfExporter: typeof Engine.pdfExporter = {
  types: ['application/pdf'],
  async write(...args) {
    return (await load()).pdfExporter.write(...args);
  },
};
