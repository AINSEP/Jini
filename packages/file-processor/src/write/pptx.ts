import PptxGenJS from 'pptxgenjs';
import { type FileExporter, type FileOperationOptions, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget, type EmbeddedImage } from './limits.js';

type Frame = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
export interface PptxSlide {
  readonly title?: string;
  readonly text?: readonly (Frame & { readonly text: string })[];
  readonly images?: readonly (Frame & EmbeddedImage)[];
  readonly notes?: string;
}

const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function* slideInputs(slides: readonly PptxSlide[]): Iterable<string | Uint8Array> {
  for (const slide of slides) {
    yield slide.title ?? '';
    yield slide.notes ?? '';
    yield* (slide.text ?? []).map(block => block.text);
    yield* (slide.images ?? []).map(block => block.bytes);
  }
}

function addSlide({ deck, slide }: { deck: PptxGenJS; slide: PptxSlide }): void {
  const page = deck.addSlide();
  if (slide.title !== undefined) page.addText(slide.title, { x: 0.5, y: 0.3, w: 12.3, h: 0.8, bold: true, fontSize: 28 });
  for (const { text, ...frame } of slide.text ?? []) page.addText(text, frame);
  for (const { bytes, type, ...frame } of slide.images ?? []) {
    const data = `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`;
    page.addImage({ ...frame, data });
  }
  if (slide.notes !== undefined) page.addNotes(slide.notes);
}

async function encodeDeck(
  { document }: { document: readonly PptxSlide[] }, { signal }: FileOperationOptions = {},
): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  for (const slide of document) {
    signal?.throwIfAborted();
    addSlide({ deck, slide });
  }
  return await deck.write({ outputType: 'nodebuffer', compression: true }) as Buffer;
}

export const pptxExporter: FileExporter<readonly PptxSlide[]> = {
  types: [mime],
  async write({ document, limits }, options = {}): Promise<WrittenFile> {
    const budget = writeBudget(limits);
    requireWithin({ count: document.length, max: budget.maxSlides, message: 'The PowerPoint deck contains too many slides.' });
    checkInputs({ inputs: slideInputs(document), budget });
    return writeBounded({ mime, format: 'PowerPoint deck', budget, encode: () => encodeDeck({ document }, options) }, options);
  },
};
