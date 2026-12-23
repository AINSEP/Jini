/** @module unpdf-engine
 * One pdf.js per process. unpdf bundles its own copy, while `pdfjs-dist` (which the PDF adapter in
 * `@jini-ai/office` reads with) is another. Both find their worker on `globalThis.pdfjsWorker`, so
 * whichever loaded second could not read a PDF. When the host has `pdfjs-dist`, unpdf uses it.
 */
import { loadEngine, MissingDocumentEngineError, reportMissingEngine } from '../base/optional-engine.js';

// Named through a variable because the worker file ships no type declarations.
const PDFJS_WORKER: string = 'pdfjs-dist/legacy/build/pdf.worker.mjs';

async function hasHostPdfJs(): Promise<boolean> {
  try {
    // Loading the worker puts this version's handler on the global, over a bundled one loaded earlier.
    await loadEngine(() => import(PDFJS_WORKER), 'pdfjs-dist');
    return true;
  } catch (cause) {
    // Without `pdfjs-dist` the bundled copy is the only one, so nothing can clash with it.
    if (cause instanceof MissingDocumentEngineError) return false;
    throw cause;
  }
}

export async function loadUnpdf(): Promise<typeof import('unpdf')> {
  const unpdf = await loadEngine(() => import('unpdf'), 'unpdf');
  // The chained catch also lets a host bundle without this optional package.
  if (await hasHostPdfJs()) await unpdf.definePDFJSModule(() => import('pdfjs-dist/legacy/build/pdf.mjs')
    .catch(cause => reportMissingEngine(cause, ['pdfjs-dist'])));
  return unpdf;
}

/**
 * unpdf's canvas factory for its bundled pdf.js, plus `getNoAlphaContext`, which the renderer of a
 * newer `pdfjs-dist` asks the factory for.
 */
export async function createPdfCanvasFactory({ canvas }: { canvas: typeof import('@napi-rs/canvas') }) {
  const { createIsomorphicCanvasFactory } = await loadUnpdf();
  const Factory = await createIsomorphicCanvasFactory(async () => canvas) as new () => object;
  return class extends Factory {
    getNoAlphaContext(surface: Pick<HTMLCanvasElement, 'getContext'>) {
      return surface.getContext('2d', { alpha: false, willReadFrequently: true });
    }
  };
}
