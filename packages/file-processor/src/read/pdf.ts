import { getDocumentProxy } from 'unpdf';
import { observed } from '@jini-ai/core/errors/idioms';
import type { ExtractedContent, FileExtractor, FileOperationOptions, FileReadLimits } from '../base/contracts.js';
import { nextPage, requireWithin } from '../base/limits.js';

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>;

async function extractPdfPageText({ pdf, index }: { pdf: Pdf; index: number }): Promise<string> {
  const page = await pdf.getPage(index + 1);
  try {
    const { items } = await page.getTextContent();
    return items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('').trimEnd();
  } finally {
    page.cleanup();
  }
}

async function readPages(
  { pdf, limits, cursor }: { pdf: Pdf; limits: FileReadLimits; cursor: number }, { signal }: FileOperationOptions = {},
): Promise<ExtractedContent> {
  const pages: string[] = [];
  let bytes = 0;
  const end = Math.min(pdf.numPages, cursor + limits.maxPages);
  // Request only the visible range. Extract-all would decode every page before applying the cap.
  for (let index = cursor; index < end; index++) {
    signal?.throwIfAborted();
    const text = await extractPdfPageText({ pdf, index });
    bytes += Buffer.byteLength(text);
    if (bytes > limits.maxOutputBytes && pages.length) break;
    requireWithin({ count: bytes, max: limits.maxOutputBytes, message: 'A PDF page exceeds the text output limit.' });
    pages.push(text);
  }
  return { kind: 'pages', pages, ...nextPage({ offset: cursor, returned: pages.length, total: pdf.numPages }) };
}

async function readCancelable(
  required: { pdf: Pdf; limits: FileReadLimits; cursor: number }, { signal }: FileOperationOptions = {},
): Promise<ExtractedContent> {
  const { pdf } = required;
  let destruction: Promise<void> | undefined;
  const destroy = () => destruction ??= pdf.loadingTask.destroy();
  const abort = () => observed({ promise: destroy() });
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    return await readPages(required, signal === undefined ? {} : { signal });
  } finally {
    signal?.removeEventListener('abort', abort);
    await destroy();
  }
}

export const pdfExtractor: FileExtractor = {
  types: ['application/pdf'],
  async extract({ bytes, limits }, { cursor = 0, signal } = {}): Promise<ExtractedContent> {
    signal?.throwIfAborted();
    requireWithin({ count: bytes.byteLength, max: limits.maxInputBytes, message: 'The PDF exceeds the input byte limit.' });
    // PDF.js can transfer its input. Disable XFA and external font/Wasm fetches.
    const pdf = await getDocumentProxy(Uint8Array.from(bytes), {
      enableXfa: false, verbosity: 0, useSystemFonts: false, disableFontFace: true, useWorkerFetch: false, useWasm: false, maxImageSize: 0,
    });
    return readCancelable({ pdf, limits, cursor }, signal === undefined ? {} : { signal });
  },
};
