import { loadEngine, MissingDocumentEngineError } from '../base/optional-engine.js';
import { readDejaVuFont } from './dejavu-font.js';
import { type PDFDocument, type PDFFont } from 'pdf-lib';
import { FileProcessingError } from '../base/contracts.js';
import type { EmbeddedImage } from './limits.js';

export type PdfFrame = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export const mime = 'application/pdf';

export function savePdf({ pdf, emptyMessage }: { pdf: PDFDocument; emptyMessage: string }): Promise<Uint8Array> {
  if (pdf.getPageCount() === 0) throw new FileProcessingError({ code: 'denied', message: emptyMessage });
  return pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
}

export async function embedTextFont(pdf: PDFDocument, bytes?: Uint8Array, subset = true): Promise<PDFFont> {
  try {
    const { default: fontkit } = await loadEngine(() => import('@pdf-lib/fontkit'), '@pdf-lib/fontkit');
    const fontBytes = bytes ?? await readDejaVuFont();
    pdf.registerFontkit(fontkit);
    return await pdf.embedFont(fontBytes, { subset });
  } catch (cause) {
    // Keep an absent peer distinct from corrupt document or font data.
    if (cause instanceof MissingDocumentEngineError) throw cause;
    throw new FileProcessingError({ code: 'denied', message: 'The PDF text font could not be embedded.', cause });
  }
}

function splitLongWord(word: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const char of word) {
    if (current && measure(current + char) > width) {
      lines.push(current);
      current = '';
    }
    current += char;
  }
  return [...lines, current];
}

export function wrapLine(line: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of line.split(/(\s+)/u)) {
    if (measure(current + word) <= width) {
      current += word;
      continue;
    }
    // Split overlong tokens at Unicode code point boundaries.
    if (current.trimEnd()) lines.push(current.trimEnd());
    const pieces = splitLongWord(word.trimStart(), width, measure);
    current = pieces.pop() ?? '';
    lines.push(...pieces);
  }
  lines.push(current);
  return lines;
}

export function requireTextCoverage(text: string, codes: ReadonlySet<number>): void {
  for (const char of text.replace(/[\r\n]/gu, '')) {
    if (!codes.has(char.codePointAt(0)!)) {
      throw new FileProcessingError({ code: 'denied', message: `The PDF font does not cover U+${char.codePointAt(0)!.toString(16).toUpperCase()}.` });
    }
  }
}

export function embedImage(pdf: PDFDocument, image: EmbeddedImage) {
  return image.type === 'png' ? pdf.embedPng(image.bytes) : pdf.embedJpg(image.bytes);
}

export function graphicFrame({ x, y, width, height }: PdfFrame): PdfFrame {
  // A negative or non-finite frame can mirror the element or corrupt the PDF operators.
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF graphics require finite coordinates and positive dimensions.' });
  }
  return { x, y, width, height };
}
