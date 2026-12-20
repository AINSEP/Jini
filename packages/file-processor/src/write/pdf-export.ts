import { loadEngine, MissingDocumentEngineError } from '../base/optional-engine.js';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { FileProcessingError, type FileExporter, type FileOperationOptions, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget, type EmbeddedImage } from './limits.js';

export interface PdfText {
  readonly text: string;
  readonly x: number;
  /** Baseline in points from the bottom edge. */
  readonly y: number;
  readonly size?: number;
  readonly maxWidth?: number;
  readonly color?: string;
}

export type PdfFrame = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
export type PdfGraphic = ({ readonly kind: 'text' } & PdfText)
  | ({ readonly kind: 'image' } & PdfFrame & EmbeddedImage)
  | ({ readonly kind: 'rectangle'; readonly color: string } & PdfFrame);

export interface PdfPage {
  readonly width: number;
  readonly height: number;
  readonly image?: EmbeddedImage;
  readonly text?: readonly PdfText[];
  readonly background?: string;
  /** Graphics in back-to-front order, in points from the bottom-left corner. */
  readonly graphics?: readonly PdfGraphic[];
}

export interface PdfExportDocument {
  readonly pages: readonly PdfPage[];
  readonly title?: string;
  /** Optional TrueType or OpenType font for scripts outside the default font. */
  readonly font?: Uint8Array;
}

export const mime = 'application/pdf';

export function savePdf({ pdf, emptyMessage }: { pdf: PDFDocument; emptyMessage: string }): Promise<Uint8Array> {
  if (pdf.getPageCount() === 0) throw new FileProcessingError({ code: 'denied', message: emptyMessage });
  return pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
}

function pdfColor(value: string) {
  if (!/^#?[\da-f]{6}$/iu.test(value)) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF colors must use six hexadecimal digits.' });
  }
  const number = Number.parseInt(value.replace(/^#/u, ''), 16);
  return rgb((number >> 16) / 255, ((number >> 8) & 255) / 255, (number & 255) / 255);
}

type DefaultFont = (pdf: PDFDocument) => Promise<PDFFont>;

export async function embedTextFont(pdf: PDFDocument, bytes: Uint8Array | undefined, defaultFont: DefaultFont): Promise<PDFFont> {
  try {
    // The renderer supplies its built-in font or its own bytes without fetching local files.
    if (bytes === undefined) return await defaultFont(pdf);
    const { default: fontkit } = await loadEngine(() => import('@pdf-lib/fontkit'), '@pdf-lib/fontkit');
    pdf.registerFontkit(fontkit);
    return await pdf.embedFont(bytes, { subset: true });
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

function wrapLine(line: string, width: number, measure: (text: string) => number): string[] {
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

function drawText(page: PDFPage, block: PdfText, font: PDFFont, codes: ReadonlySet<number>): void {
  const { text, x, y, size = 11, maxWidth = page.getWidth() - x, color = '000000' } = block;
  if (![x, y, size, maxWidth].every(Number.isFinite) || size <= 0 || maxWidth <= 0) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF text requires finite coordinates and positive size and width.' });
  }
  const normalized = text.replace(/\t/gu, '    ');
  for (const char of normalized.replace(/[\r\n]/gu, '')) {
    if (!codes.has(char.codePointAt(0)!)) {
      throw new FileProcessingError({ code: 'denied', message: `The PDF font does not cover U+${char.codePointAt(0)!.toString(16).toUpperCase()}.` });
    }
  }
  const lines = normalized.split(/\r\n?|\n/u).flatMap(line => wrapLine(line, maxWidth, value => font.widthOfTextAtSize(value, size)));
  const fill = pdfColor(color);
  for (const [index, line] of lines.entries()) page.drawText(line, { x, y: y - index * size * 1.45, size, font, color: fill });
}

function embedImage(pdf: PDFDocument, image: EmbeddedImage) {
  return image.type === 'png' ? pdf.embedPng(image.bytes) : pdf.embedJpg(image.bytes);
}

async function drawPageImage(pdf: PDFDocument, page: PDFPage, image: EmbeddedImage): Promise<void> {
  const { width, height } = page.getSize();
  const embedded = await embedImage(pdf, image);
  const size = embedded.scaleToFit(width, height);
  page.drawImage(embedded, { ...size, x: (width - size.width) / 2, y: (height - size.height) / 2 });
}

type TextFont = { face: PDFFont; codes: ReadonlySet<number> };

function graphicFrame({ x, y, width, height }: PdfFrame): PdfFrame {
  // A negative or non-finite frame can mirror the element or corrupt the PDF operators.
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF graphics require finite coordinates and positive dimensions.' });
  }
  return { x, y, width, height };
}

async function drawGraphic(pdf: PDFDocument, page: PDFPage, graphic: PdfGraphic, font?: TextFont): Promise<void> {
  switch (graphic.kind) {
    case 'text':
      // The font is prepared once only when the document contains text blocks.
      if (font) drawText(page, graphic, font.face, font.codes);
      break;
    case 'rectangle':
      page.drawRectangle({ ...graphicFrame(graphic), color: pdfColor(graphic.color) });
      break;
    case 'image':
      page.drawImage(await embedImage(pdf, graphic), graphicFrame(graphic));
      break;
  }
}

async function addPage(pdf: PDFDocument, model: PdfPage, font?: TextFont): Promise<void> {
  const { width, height, image, background } = model;
  if (![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 14400)) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF page dimensions must be positive and at most 14,400 points.' });
  }
  const page = pdf.addPage([width, height]);
  if (background !== undefined) page.drawRectangle({ width, height, color: pdfColor(background) });
  if (image !== undefined) await drawPageImage(pdf, page, image);
  if (font) {
    for (const block of model.text ?? []) drawText(page, block, font.face, font.codes);
  }
  for (const graphic of model.graphics ?? []) await drawGraphic(pdf, page, graphic, font);
}

function hasText(page: PdfPage): boolean {
  return Boolean(page.text?.length || page.graphics?.some(graphic => graphic.kind === 'text'));
}

async function encodePdf(document: PdfExportDocument, { signal }: FileOperationOptions, defaultFont: DefaultFont): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  if (document.title !== undefined) pdf.setTitle(document.title);
  const face = document.pages.some(hasText) ? await embedTextFont(pdf, document.font, defaultFont) : undefined;
  const font = face ? { face, codes: new Set(face.getCharacterSet()) } : undefined;
  for (const model of document.pages) {
    signal?.throwIfAborted();
    await addPage(pdf, model, font);
  }
  return savePdf({ pdf, emptyMessage: 'The PDF must contain at least one page.' });
}

function isPageList(document: readonly PdfPage[] | PdfExportDocument): document is readonly PdfPage[] {
  return Array.isArray(document);
}

function graphicInput(graphic: PdfGraphic): string | Uint8Array {
  switch (graphic.kind) {
    case 'text': return graphic.text;
    case 'image': return graphic.bytes;
    case 'rectangle': return graphic.color;
    // JavaScript callers can supply a kind outside the TypeScript union.
    default: throw new FileProcessingError({ code: 'denied', message: 'The PDF graphic kind must be text, image, or rectangle.' });
  }
}

function* pdfInputs({ pages, title, font }: PdfExportDocument): Iterable<string | Uint8Array> {
  if (title !== undefined) yield title;
  if (font !== undefined) yield font;
  for (const page of pages) {
    if (page.image) yield page.image.bytes;
    for (const block of page.text ?? []) yield block.text;
    for (const graphic of page.graphics ?? []) yield graphicInput(graphic);
  }
}

export function createPdfExporter(defaultFont: DefaultFont): FileExporter<readonly PdfPage[] | PdfExportDocument> {
  return {
    types: [mime],
    async write({ document, limits }, options = {}): Promise<WrittenFile> {
      const model = isPageList(document) ? { pages: document } : document;
      const budget = writeBudget(limits);
      requireWithin({ count: model.pages.length, max: budget.maxPages, message: 'The PDF contains too many pages.' });
      checkInputs({ inputs: pdfInputs(model), budget });
      return writeBounded({ mime, format: 'PDF', budget, encode: () => encodePdf(model, options, defaultFont) }, options);
    },
  };

}
