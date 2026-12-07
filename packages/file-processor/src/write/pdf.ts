import { PDFDocument } from 'pdf-lib';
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
  return pdf.save({ addDefaultPage: false });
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

async function encodeMerge(
  { inputs, maxPages }: { inputs: readonly Uint8Array[]; maxPages: number }, { signal }: FileOperationOptions = {},
): Promise<Uint8Array> {
  const merged = await PDFDocument.create();
  for (const bytes of inputs) {
    signal?.throwIfAborted();
    const source = await PDFDocument.load(bytes, { updateMetadata: false });
    requireWithin({ count: merged.getPageCount() + source.getPageCount(), max: maxPages, message: 'The merged PDF would contain too many pages.' });
    const pages = await merged.copyPages(source, source.getPageIndices());
    for (const page of pages) merged.addPage(page);
  }
  return savePdf({ pdf: merged, emptyMessage: 'The merged PDF must contain at least one page.' });
}

export async function mergePdfs(
  { inputs }: { inputs: readonly Uint8Array[] }, { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  checkInputs({ inputs, budget });
  return writeBounded({ mime, format: 'merged PDF', budget,
    encode: () => encodeMerge({ inputs, maxPages: budget.maxPages }, options) }, options);
}
