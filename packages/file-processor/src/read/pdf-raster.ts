import type { getDocumentProxy } from 'unpdf';
import { loadEngine } from '../base/optional-engine.js';
import { FileProcessingError, type FileReadLimits } from '../base/contracts.js';
import { requireWithin, resolveLimits } from '../base/limits.js';
import { loadUnpdf } from './unpdf-engine.js';

export interface PdfRasterOptions {
  readonly page: number;
  readonly longEdge?: number;
  readonly format?: 'png' | 'jpeg';
}

function rasterViewport(
  page: Awaited<ReturnType<Awaited<ReturnType<typeof getDocumentProxy>>['getPage']>>,
  longEdge: number,
) {
  const natural = page.getViewport({ scale: 1 });
  const edge = Math.min(4000, Math.max(100, longEdge));
  const scale = Math.min(4, edge / Math.max(natural.width, natural.height));
  return page.getViewport({ scale });
}

async function rasterDocument(bytes: Uint8Array) {
  const { createIsomorphicCanvasFactory, getResolvedPDFJS } = await loadUnpdf();
  const canvas = await loadEngine(() => import('@napi-rs/canvas'), '@napi-rs/canvas');
  const pdfjs = await getResolvedPDFJS();
  const CanvasFactory = await createIsomorphicCanvasFactory(async () => canvas);
  return { createCanvas: canvas.createCanvas, task: pdfjs.getDocument({ data: Uint8Array.from(bytes), CanvasFactory,
    maxImageSize: 40_000_000, enableXfa: false, useWasm: false, useWorkerFetch: false, verbosity: 0 }) };
}

export async function openPdfRaster({ bytes, limits: overrides }: {
  bytes: Uint8Array; limits?: Partial<FileReadLimits>;
}) {
  const limits = resolveLimits({ maxOutputBytes: 24 * 1024 * 1024, ...overrides });
  requireWithin({ count: bytes.length, max: limits.maxInputBytes, message: 'The PDF exceeds the input byte limit.' });
  const { createCanvas, task } = await rasterDocument(bytes);
  try {
    const doc = await task.promise;
    if (await doc.getPermissions() !== null) {
      throw new FileProcessingError({ code: 'denied', message: 'Encrypted or permission-restricted PDFs cannot be rendered.' });
    }
    return {
      pageCount: doc.numPages,
      close: () => task.destroy(),
      raster: async ({ page, longEdge = 2400, format = 'jpeg' }: PdfRasterOptions) => {
        if (!Number.isSafeInteger(page) || page < 1 || page > doc.numPages || !Number.isFinite(longEdge)) {
          throw new FileProcessingError({ code: 'denied', message: 'Select an existing PDF page and a finite raster size.' });
        }
        const selected = await doc.getPage(page);
        const viewport = rasterViewport(selected, longEdge);
        const width = Math.max(1, Math.ceil(viewport.width));
        const height = Math.max(1, Math.ceil(viewport.height));
        const canvas = createCanvas(width, height);
        try {
          await selected.render({ canvas: canvas as unknown as Parameters<typeof selected.render>[0]['canvas'], viewport, background: '#ffffff' }).promise;
          const output = format === 'png' ? await canvas.encode('png') : await canvas.encode('jpeg', 92);
          requireWithin({ count: output.length, max: limits.maxOutputBytes, message: 'The rendered page exceeds the output byte limit.' });
          return { bytes: new Uint8Array(output), width, height };
        } finally {
          canvas.width = canvas.height = 1;
          selected.cleanup();
        }
      },
    };
  } catch (cause) {
    await task.destroy();
    if (cause instanceof FileProcessingError) throw cause;
    throw new FileProcessingError({ code: 'denied', cause, message: 'The PDF could not be opened for rendering.' });
  }
}
