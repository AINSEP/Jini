import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { loadNodePdf, pdfAssetPath, pdfAssetFolders } from './node-document.js';
import { createPdf, unsupported, type PdfApi, type PdfEditPort, type PdfMergeInput, type PdfResult } from '../index.js';
import { createPdfLibEdits } from './pdf-lib.js';
import { createPdfJsText, type PageTextReader } from './pdfjs-text.js';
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

async function nodeText(readText?: PageTextReader) {
  const { load, OPS } = await loadNodePdf();
  return createPdfJsText({
    load, readText,
    imageOperators: new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat,
      OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat]),
    pathOperators: { save: OPS.save, restore: OPS.restore, transform: OPS.transform, constructPath: OPS.constructPath, endPath: OPS.endPath,
      outlinePaints: new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]) },
  });
}

async function signatureFont(font: PdfSignatureFont) {
  return readFile(new URL('../../../assets/signature-fonts/' + pdfSignatureFontFiles[font], import.meta.url));
}

export function createNodePdf({ loadFont = defaultFont, merge, readText }: {
  loadFont?: () => Promise<Uint8Array>;
  merge?: PdfEditPort['merge'];
  readText?: PageTextReader;
} = {}): PdfApi {
  let text: Promise<Awaited<ReturnType<typeof nodeText>> | undefined> | undefined;
  const getText = () => text ??= nodeText(readText).catch(() => undefined);
  const unavailable = { kind: 'error', message: 'The PDF text engine could not be initialized.' } as const;
  return createPdf({
    edits: { ...createPdfLibEdits({ loadFont, loadSignatureFont: signatureFont }), ...(merge && { merge }) },
    text: {
      signatureLines: async (input) => (await getText())?.signatureLines?.(input) ?? unavailable,
      profile: async (input) => (await getText())?.profile(input) ?? unavailable,
      extractText: async (input) => (await getText())?.extractText(input) ?? unavailable,
      layout: async (input) => (await getText())?.layout?.(input) ?? unavailable,
    },
  });
}

type MergeProcessor = (input: { inputs: { bytes: Uint8Array; appearanceFont: Uint8Array }[] },
  options: { limits: { maxInputBytes: number; maxOutputBytes: number; maxPages: number; maxBlocks: number } }) =>
  Promise<{ bytes: Uint8Array }>;

const processorFailures = ['encrypted', 'signed', 'malformed', 'xfa', 'unsupported-glyph'] as const;

export function adaptPdfMerger(merge: MergeProcessor, loadFont = defaultFont): PdfEditPort['merge'] {
  return async ({ files }: PdfMergeInput): Promise<PdfResult<Uint8Array>> => {
    if (!files.length) return { kind: 'invalid-input', message: 'Select one or more PDFs to merge.' };
    try {
      const appearanceFont = await loadFont();
      const max = Number.MAX_SAFE_INTEGER;
      const { bytes } = await merge({ inputs: files.map(file => ({ ...file, appearanceFont })) },
        { limits: { maxInputBytes: max, maxOutputBytes: max, maxPages: max, maxBlocks: max } });
      return { kind: 'ok', value: bytes };
    } catch (error) {
      // The host processor carries the concrete format reason across the adapter boundary.
      const reason = processorFailures.find(value => error instanceof Error && 'reason' in error && error.reason === value);
      return reason ? unsupported({ reason }) : { kind: 'error', message: 'The PDF files could not be merged.' };
    }
  };
}

export { createTextPdf } from './text-pdf.js';
