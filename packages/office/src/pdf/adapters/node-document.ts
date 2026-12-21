import { createRequire } from 'node:module';
import path from 'node:path';
import type { PdfBytes } from '../index.js';

const pdfjsRoot = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
export const pdfAssetFolders = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' } as const;

export function pdfAssetPath({ folder }: { folder: string }) {
  return path.join(pdfjsRoot, folder) + path.sep;
}

export async function loadNodePdf() {
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return {
    OPS,
    load: ({ bytes, maxImageSize }: PdfBytes & { maxImageSize?: number }) => getDocument({
      data: new Uint8Array(bytes), useWorkerFetch: false, stopAtErrors: true, maxImageSize,
      cMapUrl: pdfAssetPath({ folder: pdfAssetFolders.cMapUrl }),
      standardFontDataUrl: pdfAssetPath({ folder: pdfAssetFolders.standardFontDataUrl }),
      wasmUrl: pdfAssetPath({ folder: pdfAssetFolders.wasmUrl }),
      iccUrl: pdfAssetPath({ folder: 'iccs' }),
    }),
  };
}
