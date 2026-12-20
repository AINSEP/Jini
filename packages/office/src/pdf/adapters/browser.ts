import { AnnotationMode, getDocument, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist';
import type { PdfBytes, PdfResult, PdfViewDocument, PdfViewerPort } from '../index.js';
import { pdfJsFailure, readPageText, type PageTextReader } from './pdfjs-text.js';

import type { PdfAssetRequest } from '../index.js';
export type { PdfAssetRequest } from '../index.js';

interface BrowserPorts {
  createWorker: () => Worker;
  readText?: PageTextReader;
  loadAsset: (input: PdfAssetRequest) => Promise<Uint8Array>;
}

type RenderInput = Parameters<PdfViewDocument<HTMLCanvasElement>['render']>[0];
const workerUnavailable = { kind: 'error', message: 'The PDF viewer worker could not be initialized.' } as const;

async function render({ doc, input }: { doc: PDFDocumentProxy; input: RenderInput }): Promise<PdfResult<void>> {
  const { page, surface, maxWidth, signal, interactiveForms } = input;
  try {
    const proxy = await doc.getPage(page);
    if (signal?.aborted) return { kind: 'ok', value: undefined };
    const natural = proxy.getViewport({ scale: 1 });
    const scale = Math.min(maxWidth / natural.width, 2500 / natural.width, 3600 / natural.height);
    const viewport = proxy.getViewport({ scale });
    surface.width = Math.ceil(viewport.width);
    surface.height = Math.ceil(viewport.height);
    const task = proxy.render({ canvas: surface, viewport, annotationMode: interactiveForms ? AnnotationMode.ENABLE_FORMS : AnnotationMode.ENABLE });
    const cancel = () => task.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try { await task.promise; } finally { signal?.removeEventListener('abort', cancel); }
    return { kind: 'ok', value: undefined };
  } catch {
    if (signal?.aborted) return { kind: 'ok', value: undefined };
    return { kind: 'error', message: 'The PDF page could not be rendered.' };
  }
}

function viewDocument({ doc, close, readText = readPageText }: { doc: PDFDocumentProxy; close: () => Promise<void>; readText?: PageTextReader | undefined }): PdfViewDocument<HTMLCanvasElement> {
  return {
    pageCount: doc.numPages,
    close,
    render: (input) => render({ doc, input }),
    text: async ({ page }) => {
      try { return { kind: 'ok', value: { page, text: await readText({ page: await doc.getPage(page) }) } }; }
      catch (error) { return pdfJsFailure({ error }); }
    },
  };
}

async function open({ bytes, ports }: PdfBytes & { ports: BrowserPorts }): Promise<PdfResult<PdfViewDocument<HTMLCanvasElement>>> {
  let port: Worker;
  try { port = ports.createWorker(); } catch { return workerUnavailable; }
  const workerError = new Error(workerUnavailable.message);
  const failed = new Promise<never>((_, reject) => {
    port.addEventListener('error', () => reject(workerError), { once: true });
  });
  const worker = PDFWorker.create({ port });
  class Assets {
    fetch(input: PdfAssetRequest) { return ports.loadAsset(input); }
  }
  const task = getDocument({
    data: new Uint8Array(bytes), worker, BinaryDataFactory: Assets, useWorkerFetch: false,
    disableWorkerRendering: true, enableXfa: false, maxImageSize: 32_000_000,
  });
  const close = async () => {
    try { await Promise.race([task.destroy(), failed]); }
    catch { /* The worker may have exited already. */ }
    finally { worker.destroy(); port.terminate(); }
  };
  try {
    const doc = await Promise.race([task.promise, failed]);
    return { kind: 'ok', value: viewDocument({ doc, close, readText: ports.readText }) };
  } catch (error) {
    await close();
    return error === workerError ? workerUnavailable : pdfJsFailure({ error });
  }
}

export function createBrowserPdf(ports: BrowserPorts): PdfViewerPort<HTMLCanvasElement> {
  return { open: (input) => open({ ...input, ports }) };
}
