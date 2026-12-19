import { PDFDocument } from 'pdf-lib';
import { FileProcessingError, type FileOperationOptions, type FileWriteLimits, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget } from './limits.js';
import { embedTextFont, requireTextCoverage, wrapLine, savePdf, mime } from './pdf-write-primitives.js';

export interface TextPdfInput {
  readonly text: string;
  readonly title?: string;
  readonly font?: Uint8Array;
  readonly width?: number;
  readonly height?: number;
  readonly margins?: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };
  readonly fontSize?: number;
  readonly leading?: number;
}

function textFlowGeometry({
  width = 612, height = 792, fontSize = 11, leading = 16,
  margins = { top: 48, right: 48, bottom: 48, left: 48 },
}: TextPdfInput) {
  const { top, right, bottom, left } = margins;
  const availableWidth = width - left - right;
  const firstBaseline = height - top;
  // The first baseline and the full line width must fit inside the requested margins.
  const feasiblePage = [width, height].every(value => Number.isFinite(value) && value > 0 && value <= 14400);
  const positive = (value: number) => Number.isFinite(value) && value > 0;
  const fitsMargins = availableWidth > 0 && firstBaseline >= bottom;
  const nonnegative = (value: number) => Number.isFinite(value) && value >= 0;
  const feasibleFlow = [feasiblePage, fitsMargins, [top, right, bottom, left].every(nonnegative),
    [leading, fontSize].every(positive)].every(Boolean);
  if (!feasibleFlow) {
    throw new FileProcessingError({ code: 'denied', message: 'Invalid PDF text flow dimensions, margins or leading.' });
  }
  return { width, height, fontSize, leading, availableWidth, firstBaseline, bottom, left };
}

async function encodeTextPdf(
  input: TextPdfInput, maxPages: number, signal?: AbortSignal,
): Promise<Uint8Array> {
  const { width, height, fontSize, leading, availableWidth, firstBaseline, bottom, left } = textFlowGeometry(input);
  const pdf = await PDFDocument.create();
  if (input.title !== undefined) pdf.setTitle(input.title);
  const font = await embedTextFont(pdf, input.font);
  const codes = new Set(font.getCharacterSet());
  let page = pdf.addPage([width, height]);
  let y = firstBaseline;
  for (const paragraph of input.text.split(/\r\n?|\n/u)) {
    const text = paragraph.trim().replace(/\s+/gu, ' ');
    requireTextCoverage(text, codes);
    for (const line of wrapLine(text, availableWidth, value => font.widthOfTextAtSize(value, fontSize))) {
      signal?.throwIfAborted();
      // A baseline on the bottom margin still fits. Blank lines use the same leading.
      if (y < bottom) {
        requireWithin({ count: pdf.getPageCount() + 1, max: maxPages, message: 'The flowed PDF contains too many pages.' });
        page = pdf.addPage([width, height]);
        y = firstBaseline;
      }
      if (line) page.drawText(line, { x: left, y, size: fontSize, font });
      y -= leading;
    }
  }
  return savePdf({ pdf, emptyMessage: 'The flowed PDF must contain at least one page.' });
}

export async function createTextPdf(
  input: TextPdfInput,
  { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  checkInputs({ inputs: [input.text, ...[input.title, input.font].filter(value => value !== undefined)], budget });
  return writeBounded({ mime, format: 'text PDF', budget,
    encode: () => encodeTextPdf(input, budget.maxPages, options.signal) }, options);
}
