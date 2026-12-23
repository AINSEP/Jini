import { MediaValidationError } from '../../types.js';
import { MAX_DOCUMENT_BYTES } from '../../document-ingress.js';
import { DOCUMENT_CONTENT_TYPES } from '../../document-types.js';
import { boundDocumentText, DocumentTextExtractionError, type DocumentTextExtraction, type DocumentTextExtractorPort } from '../../document-text.js';
import { loadDocumentTextModule } from './optional-module.js';

type TextItem = { str?: string; hasEOL?: boolean };

interface PdfPage {
  getTextContent(): Promise<{ items: readonly TextItem[] }>;
  cleanup(): void;
}
interface PdfDocument {
  numPages: number;
  getPermissions?(): Promise<unknown>;
  getPage(page: number): Promise<PdfPage>;
  // pdf.js 5 moved destroy() off the proxy onto its loading task.
  loadingTask: { destroy(): Promise<void> };
}
interface UnpdfModule {
  getDocumentProxy(bytes: Uint8Array, options: Record<string, unknown>): Promise<PdfDocument>;
}

// Named through variables so an app without these optional packages still compiles.
const UNPDF: string = 'unpdf';
const PDFJS: string = 'pdfjs-dist/legacy/build/pdf.mjs';
const PDFJS_WORKER: string = 'pdfjs-dist/legacy/build/pdf.worker.mjs';

/** One pdf.js per process. unpdf bundles its own copy and `pdfjs-dist` (used by the PDF adapter in
 * `@jini-ai/office`) is another; both find their worker on `globalThis.pdfjsWorker`, so whichever
 * loaded second could not read a PDF. When the host has `pdfjs-dist`, unpdf uses it.
 */
async function loadUnpdfOnHostPdfJs(): Promise<UnpdfModule> {
  const unpdf = await import(UNPDF) as UnpdfModule & { definePDFJSModule(load: () => Promise<unknown>): Promise<void> };
  try {
    // Loading the worker puts this version's handler on the global, over a bundled one loaded earlier.
    await import(PDFJS_WORKER);
  } catch (cause) {
    // Without `pdfjs-dist` the bundled copy is the only one. Any other failure is a broken install.
    if (isMissingPdfJs(cause)) return unpdf;
    throw cause;
  }
  await unpdf.definePDFJSModule(() => import(PDFJS));
  return unpdf;
}

function isMissingPdfJs(cause: unknown): boolean {
  const code = (cause as { code?: unknown } | null)?.code;
  return (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') && String((cause as Error).message).includes("'pdfjs-dist'");
}

function spaceBefore(text: string, separator: string): string {
  // A literal space run already provides the separation inferred between PDF.js runs.
  return separator === ' ' && /^\s/u.test(text) ? '' : separator;
}

function viewerText(items: readonly TextItem[]): string {
  let text = '';
  let separator = '';
  for (const { str, hasEOL } of items) {
    if (str) {
      text += spaceBefore(str, separator) + str;
      separator = /\s$/u.test(str) ? '' : ' ';
    }
    if (hasEOL) separator = '\n';
  }
  return text + (separator === '\n' ? separator : '');
}

/** Extract sequential pages; never use unpdf.extractText, which fans out over every page.
 * O(visited page text) work; accumulated output is capped by maxCharacters. */
async function readPages({ pdf, limits }: { pdf: PdfDocument; limits: { maxPages: number; maxCharacters: number } }): Promise<DocumentTextExtraction> {
  let text = '';
  let pagesRead = 0;
  const pages = Math.min(pdf.numPages, limits.maxPages);
  for (let number = 1; number <= pages; number++) {
    const page = await pdf.getPage(number);
    try {
      const content = await page.getTextContent();
      const pageText = (number > 1 ? '\n' : '') + viewerText(content.items);
      const bounded = boundDocumentText({ text: pageText, maxCharacters: limits.maxCharacters - text.length });
      text += bounded.text;
      pagesRead++;
      if (bounded.truncated || text.length === limits.maxCharacters) {
        return { text, truncated: bounded.truncated || number < pdf.numPages, pagesRead, totalPages: pdf.numPages };
      }
    } finally { page.cleanup(); }
  }
  return { text, truncated: pagesRead < pdf.numPages, pagesRead, totalPages: pdf.numPages };
}

/** Destroy the same parser exactly once on cancellation or completion. A cancelled parser's
 * pending text operation is released by PDF.js teardown; the finalizer observes teardown errors. */
async function readCancelablePdf({ pdf, limits, signal }: { pdf: PdfDocument; limits: { maxPages: number; maxCharacters: number }; signal?: AbortSignal }) {
  let destruction: Promise<void> | undefined;
  const destroy = () => destruction ??= pdf.loadingTask.destroy();
  const abort = () => { void destroy().catch(() => undefined); }; // Observed again by finally.
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    // PDFs with an empty user password can load successfully and still be protected.
    const permissions = await pdf.getPermissions?.();
    if (permissions != null) {
      throw new DocumentTextExtractionError({ code: 'DOCUMENT_TEXT_FAILED', message: 'Encrypted or permission-restricted PDFs cannot be read.' });
    }
    return await readPages({ pdf, limits });
  } finally {
    signal?.removeEventListener('abort', abort);
    await destroy();
  }
}

/** Optional pure-JS PDF adapter; constructing it imports no SDK. Only embedded text, no OCR.
 * @param optional.loadModule Loader port for deterministic adapter tests.
 * @returns The core document-text port; corrupt/encrypted sources throw typed failures.
 * @example createUnpdfDocumentTextExtractor({})
 */
export function createUnpdfDocumentTextExtractor(_required: Record<string, never>,
  { loadModule }: { loadModule?: () => Promise<UnpdfModule> } = {}): DocumentTextExtractorPort {
  return { contentType: DOCUMENT_CONTENT_TYPES.pdf, async extract({ bytes, limits }, { signal }: { signal?: AbortSignal } = {}) {
    signal?.throwIfAborted();
    if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new MediaValidationError({ message: `document exceeds the ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB limit` });
    const sdk = await loadDocumentTextModule<UnpdfModule>({ name: 'unpdf', load: loadModule ?? loadUnpdfOnHostPdfJs });
    try {
      // Copy: PDF.js can transfer/detach its input. Disable eval and external font/wasm fetches.
      const pdf = await sdk.getDocumentProxy(Uint8Array.from(bytes), { isEvalSupported: false,
        useSystemFonts: false, disableFontFace: true, useWorkerFetch: false, useWasm: false, maxImageSize: 0 });
      return await readCancelablePdf({ pdf, limits, ...(signal ? { signal } : {}) });
    } catch (cause) {
      if (cause instanceof DocumentTextExtractionError) throw cause;
      const message = cause instanceof Error && cause.name === 'PasswordException'
        ? 'Encrypted PDFs cannot be read.'
        : 'PDF text extraction failed because the document could not be parsed.';
      throw new DocumentTextExtractionError({ code: 'DOCUMENT_TEXT_FAILED', message, cause });
    }
  } };
}
