import type { getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import { loadEngine } from '../base/optional-engine.js';

import { observed } from '@jini-ai/core/errors/idioms';
import { FileProcessingError, type FileExtractor, type FileReadLimits } from '../base/contracts.js';
import { nextPage, requireWithin } from '../base/limits.js';
import { createPdfViewerReader } from './pdf-viewer.js';
export { findPdfSignatureLines, type PdfSigningSuggestion } from './pdf-signature-lines.js';

const loadUnpdf = () => loadEngine(() => import('unpdf'), 'unpdf');

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>;

type PdfPage = Awaited<ReturnType<Pdf['getPage']>>;
type TextItems = Awaited<ReturnType<PdfPage['getTextContent']>>['items'];
type TextItem = Extract<TextItems[number], { str: string }>;
type Viewport = ReturnType<PdfPage['getViewport']>;

export interface PdfTextRun {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PdfPageLayout {
  readonly page: number;
  readonly width: number;
  readonly height: number;
  readonly scanned: boolean;
  /** Text boxes in fractions of the rotated page, measured from the top left. */
  readonly runs: readonly PdfTextRun[];
}

interface PdfReadOptions extends NonNullable<Parameters<FileExtractor['extract']>[1]> {
  /** One-based page numbers, in the desired output order. */
  readonly pages?: readonly number[];
  readonly layout?: boolean;
}

interface PdfExtraction {
  readonly kind: 'pages';
  readonly pages: readonly string[];
  readonly nextCursor?: string;
  readonly layout?: readonly PdfPageLayout[];
}

function spaceBefore(text: string, separator: string): string {
  // A literal space run already provides the separation inferred between PDF.js runs.
  return separator === ' ' && /^\s/u.test(text) ? '' : separator;
}

function viewerText(items: TextItems): string {
  let text = '';
  let separator = '';
  for (const item of items) {
    if (!('str' in item)) continue;
    const { str, hasEOL } = item;
    if (str) {
      text += spaceBefore(str, separator) + str;
      separator = /\s$/u.test(str) ? '' : ' ';
    }
    if (hasEOL) separator = '\n';
  }
  return text.trim();
}

function textRun(item: TextItem, viewport: Viewport, userUnit: number): PdfTextRun[] {
  const [a, b, , , tx, ty] = item.transform as [number, number, number, number, number, number];
  const scale = Math.hypot(a, b);
  if (!scale || !item.str.trim()) return [];
  const [x, y] = viewport.convertToViewportPoint(tx, ty) as [number, number];
  const [endX, endY] = viewport.convertToViewportPoint(tx + a * item.width / scale, ty + b * item.width / scale) as [number, number];
  const size = item.height * userUnit;
  // Rotated text can advance vertically in the viewer.
  const horizontal = Math.abs(endX - x) >= Math.abs(endY - y);
  return [{
    text: item.str.trim(),
    x: Math.max(0, horizontal ? Math.min(x, endX) : x - size) / viewport.width,
    y: Math.max(0, horizontal ? y - size : Math.min(y, endY)) / viewport.height,
    width: (horizontal ? Math.abs(endX - x) : size) / viewport.width,
    height: (horizontal ? size : Math.abs(endY - y)) / viewport.height,
  }];
}

function pdfImageOperators({ OPS }: Awaited<ReturnType<typeof getResolvedPDFJS>>): ReadonlySet<number> {
  return new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject,
    OPS.paintInlineImageXObjectGroup, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObject,
    OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat]);
}

async function hasImage(page: PdfPage): Promise<boolean> {
  const { getResolvedPDFJS } = await loadUnpdf();
  const images = pdfImageOperators(await getResolvedPDFJS());
  const { fnArray } = await page.getOperatorList();
  return fnArray.some(operator => images.has(operator));
}

async function extractPdfPage(pdf: Pdf, number: number, layout: boolean) {
  const page = await pdf.getPage(number);
  try {
    const { items } = await page.getTextContent();
    const text = viewerText(items);
    if (!layout) return { text };
    const viewport = page.getViewport({ scale: 1 });
    const runs = items.flatMap(item => 'str' in item ? textRun(item, viewport, page.userUnit) : []);
    return { text, layout: { page: number, width: viewport.width, height: viewport.height,
      scanned: !text && await hasImage(page), runs } };
  } finally {
    page.cleanup();
  }
}

function validateSelection(pages: readonly number[] | undefined, total: number): void {
  if (pages === undefined) return;
  if (!pages.length || pages.some(page => !Number.isSafeInteger(page) || page < 1 || page > total)) {
    throw new FileProcessingError({ code: 'denied', message: `Select one or more PDF pages between 1 and ${total}.` });
  }
  if (new Set(pages).size !== pages.length) {
    throw new FileProcessingError({ code: 'denied', message: 'Selected PDF page numbers must be unique.' });
  }
}

function readWindow(pdf: Pdf, limits: FileReadLimits, { pages, cursor = 0 }: PdfReadOptions) {
  validateSelection(pages, pdf.numPages);
  const total = pages?.length ?? pdf.numPages;
  const end = Math.min(total, cursor + limits.maxPages);
  return { cursor, total, end, pageAt: (index: number) => pages?.[index] ?? index + 1 };
}

async function readPages({ pdf, limits }: { pdf: Pdf; limits: FileReadLimits },
  options: PdfReadOptions): Promise<PdfExtraction> {
  const { layout = false, signal } = options;
  const { cursor, total, end, pageAt } = readWindow(pdf, limits, options);
  const pages: string[] = [];
  const layouts: PdfPageLayout[] = [];
  let bytes = 0;
  // Request only the visible range. Extract-all would decode every page before applying the cap.
  for (let index = cursor; index < end; index++) {
    signal?.throwIfAborted();
    const result = await extractPdfPage(pdf, pageAt(index), layout);
    bytes += Buffer.byteLength(result.text);
    if (bytes > limits.maxOutputBytes && pages.length) break;
    requireWithin({ count: bytes, max: limits.maxOutputBytes, message: 'A PDF page exceeds the text output limit.' });
    pages.push(result.text);
    if (result.layout) layouts.push(result.layout);
  }
  return { kind: 'pages', pages, ...nextPage({ offset: cursor, returned: pages.length, total }),
    ...(layout ? { layout: layouts } : {}) };
}

async function readCancelable(
  required: { pdf: Pdf; limits: FileReadLimits }, options: PdfReadOptions,
): Promise<PdfExtraction> {
  const { pdf } = required;
  const { signal } = options;
  let destruction: Promise<void> | undefined;
  const destroy = () => destruction ??= pdf.loadingTask.destroy();
  const abort = () => observed({ promise: destroy() });
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    // An encrypted PDF may open without a password but still declare usage restrictions.
    if (await pdf.getPermissions() !== null) {
      throw new FileProcessingError({ code: 'denied', message: 'Encrypted or permission-restricted PDFs cannot be read.' });
    }
    return await readPages(required, options);
  } finally {
    signal?.removeEventListener('abort', abort);
    await destroy();
  }
}

async function openPdf(bytes: Uint8Array, layout: boolean): Promise<Pdf> {
  const { getDocumentProxy } = await loadUnpdf();
  try {
    // PDF.js can transfer its input. Disable XFA and external font/Wasm fetches.
    return await getDocumentProxy(Uint8Array.from(bytes), {
      enableXfa: false, verbosity: 0, useSystemFonts: false, disableFontFace: true, useWorkerFetch: false, useWasm: false,
      // Layout inspects bounded image operators, while ordinary text extraction skips images.
      maxImageSize: layout ? 16_777_216 : 0,
    });
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'PasswordException') {
      throw new FileProcessingError({ code: 'denied', message: 'Encrypted PDFs cannot be read.', cause });
    }
    throw new FileProcessingError({ code: 'denied', message: 'The input PDF is malformed and could not be opened.', cause });
  }
}

export const pdfExtractor = {
  types: ['application/pdf'],
  async extract({ bytes, limits }: Parameters<FileExtractor['extract']>[0], options: PdfReadOptions = {}): Promise<PdfExtraction> {
    const { signal } = options;
    signal?.throwIfAborted();
    requireWithin({ count: bytes.byteLength, max: limits.maxInputBytes, message: 'The PDF exceeds the input byte limit.' });
    const pdf = await openPdf(bytes, options.layout ?? false);
    try {
      return await readCancelable({ pdf, limits }, options);
    } catch (cause) {
      signal?.throwIfAborted();
      if (cause instanceof FileProcessingError) throw cause;
      throw new FileProcessingError({ code: 'denied', message: 'The PDF page text or layout could not be extracted.', cause });
    }
  },
} satisfies FileExtractor;


/** Open the viewer-compatible reader with the bundled Node PDF.js implementation. */
export async function openPdfViewer(input: Parameters<ReturnType<typeof createPdfViewerReader>['open']>[0]) {
  const { getResolvedPDFJS } = await loadUnpdf();
  const pdfjs = await getResolvedPDFJS();
  return createPdfViewerReader(bytes => pdfjs.getDocument({
    data: bytes, enableXfa: false, disableFontFace: true, useSystemFonts: false,
    verbosity: 0, useWorkerFetch: false, useWasm: false, maxImageSize: 16_777_216,
  }), pdfjs.OPS, pdfImageOperators(pdfjs)).open(input);
}
