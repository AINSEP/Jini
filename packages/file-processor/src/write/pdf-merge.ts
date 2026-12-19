import { PDFDocument, type PDFPage } from 'pdf-lib';
import { FileProcessingError, type FileOperationOptions, type FileWriteLimits, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { writeBounded, writeBudget } from './limits.js';
import { savePdf, mime, type PdfFrame } from './pdf-write-primitives.js';
import { loadEditablePdf, flattenForm } from './pdf-forms.js';

export interface PdfMergeInput {
  readonly bytes: Uint8Array;
  /** One-based page numbers in output order. */
  readonly pages?: readonly number[];
  /** Uniform scale for both content and page geometry. */
  readonly scale?: number;
  /** Exact output page dimensions in points, with independent axis scaling. */
  readonly size?: { readonly width: number; readonly height: number };
  readonly appearanceFont?: Uint8Array;
}

export function selectedIndices(source: PDFDocument, pages: PdfMergeInput['pages'], available: number): number[] {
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

function scalePage(page: PDFPage, target: { width: number; height: number }): void {
  const { width, height } = target;
  if (![width, height].every(size => Number.isFinite(size) && size > 0 && size <= 14400)) {
    throw new FileProcessingError({ code: 'denied', message: 'Scaled PDF page dimensions must be positive and at most 14,400 points.' });
  }
  const xScale = width / page.getWidth();
  const yScale = height / page.getHeight();
  // A malformed source box cannot supply a usable scale for the output content.
  if (![xScale, yScale].every(scale => Number.isFinite(scale) && scale > 0)) {
    throw new FileProcessingError({ code: 'denied', message: 'Source PDF dimensions must be positive and finite.' });
  }
  // PDF-lib scales content and annotations, but setSize preserves custom box origins
  // and dimensions. Scale every page box in the same coordinate system as the artwork.
  const scaleBox = (box: PdfFrame) => [
    box.x * xScale, box.y * yScale, box.width * xScale, box.height * yScale,
  ] as const;
  const [x, y] = scaleBox(page.getMediaBox());
  const crop = scaleBox(page.getCropBox());
  const bleed = scaleBox(page.getBleedBox());
  const trim = scaleBox(page.getTrimBox());
  const art = scaleBox(page.getArtBox());
  page.scaleContent(xScale, yScale);
  page.scaleAnnotations(xScale, yScale);
  page.setMediaBox(x, y, width, height);
  page.setCropBox(...crop);
  page.setBleedBox(...bleed);
  page.setTrimBox(...trim);
  page.setArtBox(...art);
}

function resizeMergePage(page: PDFPage, scale: number, size: PdfMergeInput['size']): void {
  // Preserve the original page dictionaries and annotations for an unscaled copy.
  if (size === undefined && scale === 1) return;
  const original = page.getSize();
  scalePage(page, size ?? { width: original.width * scale, height: original.height * scale });
}

async function appendInput(merged: PDFDocument, input: PdfMergeInput, maxPages: number): Promise<void> {
  const { scale = 1, bytes, pages, size } = input;
  // Combining both options makes the requested final page dimensions ambiguous.
  if (size !== undefined && input.scale !== undefined) {
    throw new FileProcessingError({ code: 'denied', message: 'Specify either PDF merge scale or exact page size.' });
  }
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF merge scale must be a positive finite number.' });
  }
  const source = await loadEditablePdf(bytes);
  const indices = selectedIndices(source, pages, maxPages - merged.getPageCount());
  await flattenForm(source, input.appearanceFont);
  for (const page of await merged.copyPages(source, indices)) {
    resizeMergePage(page, scale, size);
    merged.addPage(page);
  }
}

type MergeSource = Uint8Array | PdfMergeInput;

async function* boundedMergeInputs(
  inputs: readonly MergeSource[] | AsyncIterable<MergeSource>,
  budget: ReturnType<typeof writeBudget>,
  title?: string,
  signal?: AbortSignal,
): AsyncIterable<PdfMergeInput> {
  let count = title === undefined ? 0 : 1;
  let bytes = Buffer.byteLength(title ?? '');
  requireWithin({ count, max: budget.maxBlocks, message: 'The document contains too many text or image blocks.' });
  requireWithin({ count: bytes, max: budget.maxInputBytes, message: 'The source content exceeds the input byte limit.' });
  for await (const input of inputs) {
    signal?.throwIfAborted();
    const source = input instanceof Uint8Array ? { bytes: input } : input;
    requireWithin({ count: ++count, max: budget.maxBlocks, message: 'The document contains too many text or image blocks.' });
    bytes += source.bytes.byteLength + (source.appearanceFont?.byteLength ?? 0);
    requireWithin({ count: bytes, max: budget.maxInputBytes, message: 'The source content exceeds the input byte limit.' });
    yield source;
    // Check before pulling the next capture from an asynchronous producer.
    signal?.throwIfAborted();
  }
}

async function encodeMerge(
  inputs: AsyncIterable<PdfMergeInput>, maxPages: number, title?: string,
): Promise<Uint8Array> {
  const merged = await PDFDocument.create();
  if (title !== undefined) merged.setTitle(title);
  for await (const input of inputs) await appendInput(merged, input, maxPages);
  return savePdf({ pdf: merged, emptyMessage: 'The merged PDF must contain at least one page.' });
}

export async function mergePdfs(
  { inputs, title }: { inputs: readonly MergeSource[] | AsyncIterable<MergeSource>; title?: string },
  { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  const sources = boundedMergeInputs(inputs, budget, title, options.signal);
  return writeBounded({ mime, format: 'merged PDF', budget,
    encode: () => encodeMerge(sources, budget.maxPages, title) }, options);
}
