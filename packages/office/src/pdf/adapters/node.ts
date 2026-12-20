import { mergePdfs, PdfEditError } from '@jini-ai/file-processor/write/pdf';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { loadNodePdf, pdfAssetPath, pdfAssetFolders } from './node-document.js';
import { createPdf, unsupported, type PdfApi, type PdfMergeInput, type PdfResult } from '../index.js';
import { createPdfLibEdits } from './pdf-lib.js';
import { createPdfJsText } from './pdfjs-text.js';
import { pdfSignatureFontFiles } from '../fonts.js';
import type { PdfSignatureFont } from '../signing.js';
import type { PdfAssetRequest } from './browser.js';

const resolve = createRequire(import.meta.url).resolve;
export { openPdfRaster } from './raster.js';

export async function readPdfViewerAsset({ kind, filename }: PdfAssetRequest): Promise<Uint8Array> {
  if (!Object.hasOwn(pdfAssetFolders, kind) || !/^[\w-]+(?:\.[\w-]+)+$/u.test(filename)) {
    throw new Error('Unknown PDF viewer asset.');
  }
  return new Uint8Array(await readFile(path.join(pdfAssetPath({ folder: pdfAssetFolders[kind] }), filename)));
}

async function defaultFont() {
  return readFile(resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
}

async function nodeText() {
  const { load, OPS } = await loadNodePdf();
  return createPdfJsText({
    load,
    imageOperators: new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat,
      OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat]),
    pathOperators: { save: OPS.save, restore: OPS.restore, transform: OPS.transform, constructPath: OPS.constructPath, endPath: OPS.endPath },
  });
}

async function signatureFont(font: PdfSignatureFont) {
  return readFile(new URL('../../../assets/signature-fonts/' + pdfSignatureFontFiles[font], import.meta.url));
}

export function createNodePdf({ loadFont = defaultFont }: { loadFont?: () => Promise<Uint8Array> } = {}): PdfApi {
  let text: Promise<Awaited<ReturnType<typeof nodeText>> | undefined> | undefined;
  const getText = () => text ??= nodeText().catch(() => undefined);
  const unavailable = { kind: 'error', message: 'The PDF text engine could not be initialized.' } as const;
  return createPdf({
    edits: { ...createPdfLibEdits({ loadFont, loadSignatureFont: signatureFont }),
      merge: (input) => mergeFiles(input, loadFont),
    },
    text: {
      signatureLines: async (input) => (await getText())?.signatureLines?.(input) ?? unavailable,
      profile: async (input) => (await getText())?.profile(input) ?? unavailable,
      extractText: async (input) => (await getText())?.extractText(input) ?? unavailable,
      layout: async (input) => (await getText())?.layout?.(input) ?? unavailable,
    },
  });
}

async function mergeFiles({ files }: PdfMergeInput, loadFont: () => Promise<Uint8Array>): Promise<PdfResult<Uint8Array>> {
  if (!files.length) return { kind: 'invalid-input', message: 'Select one or more PDFs to merge.' };
  try {
    const appearanceFont = await loadFont();
    const max = Number.MAX_SAFE_INTEGER;
    const { bytes } = await mergePdfs({ inputs: files.map(file => ({ ...file, appearanceFont })) },
      { limits: { maxInputBytes: max, maxOutputBytes: max, maxPages: max, maxBlocks: max } });
    return { kind: 'ok', value: bytes };
  } catch (error) {
    // The processor reports protected and malformed inputs with a specific format reason.
    if (error instanceof PdfEditError) return unsupported({ reason: error.reason });
    return { kind: 'error', message: 'The PDF files could not be merged.' };
  }
}

export { createTextPdf } from './text-pdf.js';
