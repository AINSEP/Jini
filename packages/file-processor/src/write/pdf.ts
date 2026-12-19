import { EncryptedPDFError, PDFDict, PDFDocument, PDFForm, PDFName, type PDFObject, type PDFPage } from 'pdf-lib';
import { FileProcessingError, type FileExporter, type FileOperationOptions, type FileWriteLimits, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget, type EmbeddedImage } from './limits.js';

export interface PdfPage {
  readonly width: number;
  readonly height: number;
  readonly image?: EmbeddedImage;
}

const mime = 'application/pdf';

function savePdf({ pdf, emptyMessage }: { pdf: PDFDocument; emptyMessage: string }): Promise<Uint8Array> {
  if (pdf.getPageCount() === 0) throw new FileProcessingError({ code: 'denied', message: emptyMessage });
  return pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
}

async function addPage({ pdf, model }: { pdf: PDFDocument; model: PdfPage }): Promise<void> {
  const { width, height, image } = model;
  if (![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 14400)) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF page dimensions must be positive and at most 14,400 points.' });
  }
  const page = pdf.addPage([width, height]);
  if (image === undefined) return;
  const embedded = image.type === 'png' ? await pdf.embedPng(image.bytes) : await pdf.embedJpg(image.bytes);
  const size = embedded.scaleToFit(width, height);
  page.drawImage(embedded, { ...size, x: (width - size.width) / 2, y: (height - size.height) / 2 });
}

async function encodePdf({ document }: { document: readonly PdfPage[] }, { signal }: FileOperationOptions = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (const model of document) {
    signal?.throwIfAborted();
    await addPage({ pdf, model });
  }
  return savePdf({ pdf, emptyMessage: 'The PDF must contain at least one page.' });
}

export const pdfExporter: FileExporter<readonly PdfPage[]> = {
  types: [mime],
  async write({ document, limits }, options = {}): Promise<WrittenFile> {
    const budget = writeBudget(limits);
    requireWithin({ count: document.length, max: budget.maxPages, message: 'The PDF contains too many pages.' });
    checkInputs({ inputs: document.flatMap(page => page.image ? [page.image.bytes] : []), budget });
    return writeBounded({ mime, format: 'PDF', budget,
      encode: () => encodePdf({ document }, options) }, options);
  },
};

export interface PdfMergeInput {
  readonly bytes: Uint8Array;
  /** One-based page numbers in output order. */
  readonly pages?: readonly number[];
  /** Uniform scale for both content and page geometry. */
  readonly scale?: number;
}

async function loadEditablePdf(bytes: Uint8Array): Promise<PDFDocument> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  } catch (cause) {
    if (cause instanceof EncryptedPDFError) {
      throw new FileProcessingError({ code: 'denied', message: 'Encrypted PDFs cannot be edited or merged.', cause });
    }
    throw new FileProcessingError({ code: 'denied', message: 'The input PDF is malformed and could not be opened.', cause });
  }
  const permissions = pdf.catalog.lookup(PDFName.of('Perms'));
  if (permissions instanceof PDFDict && permissions.has(PDFName.of('DocMDP'))) {
    throw new FileProcessingError({ code: 'denied', message: 'A certified PDF with document modification restrictions cannot be edited or merged.' });
  }
  // Rewriting a signed PDF invalidates the signature byte ranges.
  if (pdf.context.enumerateIndirectObjects().some(([, object]) => object instanceof PDFDict
    && object.has(PDFName.of('ByteRange')) && object.has(PDFName.of('Contents')))) {
    throw new FileProcessingError({ code: 'denied', message: 'Digitally signed PDFs cannot be edited or merged.' });
  }
  return pdf;
}

function fieldWidgets(pdf: PDFDocument, form: PDFForm): Set<PDFObject> {
  const widgets = new Set<PDFObject>();
  for (const field of form.getFields()) {
    for (const { dict } of field.acroField.getWidgets()) {
      widgets.add(dict);
      const ref = pdf.context.getObjectRef(dict);
      if (ref) widgets.add(ref);
    }
  }
  return widgets;
}

function removeFlattenedWidgets(pdf: PDFDocument, widgets: Set<PDFObject>): void {
  for (const { node } of pdf.getPages()) {
    const annotations = node.Annots();
    if (!annotations) continue;
    // Separate widget refs can survive pdf-lib flattening. Keep unrelated annotations intact.
    for (let index = annotations.size() - 1; index >= 0; index--) {
      if (widgets.has(annotations.get(index))) annotations.remove(index);
    }
  }
}

function flattenForm(pdf: PDFDocument): void {
  const acroForm = pdf.catalog.getAcroForm();
  if (!acroForm) return;
  const form = PDFForm.of(acroForm, pdf);
  if (form.hasXFA()) {
    throw new FileProcessingError({ code: 'denied', message: 'XFA PDF forms cannot be flattened.' });
  }
  const widgets = fieldWidgets(pdf, form);
  try {
    form.updateFieldAppearances();
    form.flatten({ updateFieldAppearances: false });
  } catch (cause) {
    throw new FileProcessingError({ code: 'denied', message: 'The PDF form field appearances could not be flattened.', cause });
  }
  removeFlattenedWidgets(pdf, widgets);
}

export async function flattenPdf(
  { bytes }: { bytes: Uint8Array }, { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  checkInputs({ inputs: [bytes], budget });
  return writeBounded({ mime, format: 'flattened PDF', budget, encode: async () => {
    const pdf = await loadEditablePdf(bytes);
    requireWithin({ count: pdf.getPageCount(), max: budget.maxPages, message: 'The PDF contains too many pages to flatten.' });
    options.signal?.throwIfAborted();
    flattenForm(pdf);
    return savePdf({ pdf, emptyMessage: 'The PDF to flatten must contain at least one page.' });
  } }, options);
}

function selectedIndices(source: PDFDocument, pages: PdfMergeInput['pages'], available: number): number[] {
  const total = source.getPageCount();
  const count = pages?.length ?? total;
  requireWithin({ count, max: available, message: 'The merged PDF would contain too many pages.' });
  if (!count) throw new FileProcessingError({ code: 'denied', message: 'Each merge input must select at least one PDF page.' });
  if (pages === undefined) return source.getPageIndices();
  if (pages.some(page => !Number.isSafeInteger(page) || page < 1 || page > total)) {
    throw new FileProcessingError({ code: 'denied', message: `Merge page numbers must be between 1 and ${total}.` });
  }
  if (new Set(pages).size !== pages.length) {
    throw new FileProcessingError({ code: 'denied', message: 'Merge page numbers must be unique within each input.' });
  }
  return pages.map(page => page - 1);
}

function scalePage(page: PDFPage, scale: number): void {
  const { width, height } = page.getSize();
  if (![width * scale, height * scale].every(size => Number.isFinite(size) && size > 0 && size <= 14400)) {
    throw new FileProcessingError({ code: 'denied', message: 'Scaled PDF page dimensions must be positive and at most 14,400 points.' });
  }
  page.scale(scale, scale);
}

async function appendInput(merged: PDFDocument, input: PdfMergeInput, maxPages: number): Promise<void> {
  const { scale = 1, bytes, pages } = input;
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF merge scale must be a positive finite number.' });
  }
  const source = await loadEditablePdf(bytes);
  const indices = selectedIndices(source, pages, maxPages - merged.getPageCount());
  flattenForm(source);
  for (const page of await merged.copyPages(source, indices)) {
    // Preserve the original page dictionaries and annotations for an unscaled copy.
    if (scale !== 1) scalePage(page, scale);
    merged.addPage(page);
  }
}

async function encodeMerge(
  { inputs, title, maxPages }: { inputs: readonly PdfMergeInput[]; title?: string; maxPages: number },
  { signal }: FileOperationOptions,
): Promise<Uint8Array> {
  const merged = await PDFDocument.create();
  if (title !== undefined) merged.setTitle(title);
  for (const input of inputs) {
    signal?.throwIfAborted();
    await appendInput(merged, input, maxPages);
  }
  return savePdf({ pdf: merged, emptyMessage: 'The merged PDF must contain at least one page.' });
}

export async function mergePdfs(
  { inputs, title }: { inputs: readonly (Uint8Array | PdfMergeInput)[]; title?: string },
  { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  const sources = inputs.map(input => input instanceof Uint8Array ? { bytes: input } : input);
  checkInputs({ inputs: [...sources.map(input => input.bytes), ...(title === undefined ? [] : [title])], budget });
  return writeBounded({ mime, format: 'merged PDF', budget,
    encode: () => encodeMerge({ inputs: sources, maxPages: budget.maxPages, ...(title === undefined ? {} : { title }) }, options) }, options);
}
