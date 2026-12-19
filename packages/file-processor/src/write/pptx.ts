import PptxGenJS from 'pptxgenjs';
import { FileProcessingError, type FileExporter, type FileOperationOptions, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget, type EmbeddedImage } from './limits.js';

type Frame = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
type SlideText = Frame & {
  readonly text: string;
  readonly fontFace?: string;
  readonly fontSize?: number;
  readonly bold?: boolean;
  readonly color?: string;
  readonly align?: 'left' | 'center' | 'right';
};
type SlideImage = Frame & EmbeddedImage & { readonly altText?: string };
export type PptxGraphic = { readonly kind: 'text' } & SlideText
  | { readonly kind: 'image' } & SlideImage
  | ({ readonly kind: 'rectangle'; readonly color: string } & Frame);

export interface PptxSlide {
  readonly title?: string;
  readonly text?: readonly SlideText[];
  readonly images?: readonly SlideImage[];
  readonly notes?: string;
  readonly background?: string;
  /** Graphics in back-to-front order, positioned in inches. */
  readonly graphics?: readonly PptxGraphic[];
}

export interface PptxDocument {
  readonly title?: string;
  readonly slides: readonly PptxSlide[];
}

const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function isSlideList(document: readonly PptxSlide[] | PptxDocument): document is readonly PptxSlide[] {
  return Array.isArray(document);
}

function* graphicInputs(graphics: readonly PptxGraphic[]): Iterable<string | Uint8Array> {
  for (const graphic of graphics) {
    switch (graphic.kind) {
      case 'text': yield graphic.text; break;
      case 'image': yield graphic.bytes; break;
      // Rectangles consume a block even though they carry no text or image data.
      case 'rectangle': yield ''; break;
    }
  }
}

function* slideInputs({ slides, title }: PptxDocument): Iterable<string | Uint8Array> {
  if (title !== undefined) yield title;
  for (const slide of slides) {
    yield slide.title ?? '';
    yield slide.notes ?? '';
    yield* (slide.text ?? []).map(block => block.text);
    yield* (slide.images ?? []).map(block => block.bytes);
    yield* graphicInputs(slide.graphics ?? []);
  }
}

function colorHex(value: string): string {
  if (!/^#?[\da-f]{6}$/iu.test(value)) {
    throw new FileProcessingError({ code: 'denied', message: 'PowerPoint colors must use six hexadecimal digits.' });
  }
  return value.replace(/^#/u, '');
}

type Slide = ReturnType<PptxGenJS['addSlide']>;

function addImage(page: Slide, { bytes, type, x, y, w, h, altText }: SlideImage): void {
  const data = `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`;
  page.addImage({ x, y, w, h, data, ...(altText === undefined ? {} : { altText }) });
}

function addText(page: Slide, { text, color, x, y, w, h, fontFace, fontSize, bold, align }: SlideText, positioned: boolean): void {
  // A rendered text line already has its own frame. Office must keep its baseline and width.
  page.addText(text, { x, y, w, h,
    ...(fontFace === undefined ? {} : { fontFace }),
    ...(fontSize === undefined ? {} : { fontSize }),
    ...(bold === undefined ? {} : { bold }),
    ...(align === undefined ? {} : { align }), ...(color === undefined ? {} : { color: colorHex(color) }),
    ...(positioned ? { margin: 0, valign: 'middle', wrap: false } : {}) });
}

function addGraphic(deck: PptxGenJS, page: Slide, graphic: PptxGraphic): void {
  switch (graphic.kind) {
    case 'text': {
      addText(page, graphic, true);
      break;
    }
    case 'image': {
      addImage(page, graphic);
      break;
    }
    case 'rectangle': {
      const { x, y, w, h, color } = graphic;
      page.addShape(deck.ShapeType.rect, { x, y, w, h, line: { transparency: 100 }, fill: { color: colorHex(color) } });
      break;
    }
  }
}

function addSlide(deck: PptxGenJS, slide: PptxSlide): void {
  const page = deck.addSlide();
  if (slide.background !== undefined) page.background = { color: colorHex(slide.background) };
  if (slide.title !== undefined) page.addText(slide.title, { x: 0.5, y: 0.3, w: 12.3, h: 0.8, bold: true, fontSize: 28 });
  for (const block of slide.text ?? []) addText(page, block, false);
  for (const image of slide.images ?? []) addImage(page, image);
  for (const graphic of slide.graphics ?? []) addGraphic(deck, page, graphic);
  if (slide.notes !== undefined) page.addNotes(slide.notes);
}

async function encodeDeck(document: PptxDocument, { signal }: FileOperationOptions): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  if (document.title !== undefined) deck.title = deck.subject = document.title;
  for (const slide of document.slides) {
    signal?.throwIfAborted();
    addSlide(deck, slide);
  }
  return await deck.write({ outputType: 'nodebuffer', compression: true }) as Buffer;
}

export const pptxExporter: FileExporter<readonly PptxSlide[] | PptxDocument> = {
  types: [mime],
  async write({ document, limits }, options = {}): Promise<WrittenFile> {
    const model = isSlideList(document) ? { slides: document } : document;
    const budget = writeBudget(limits);
    requireWithin({ count: model.slides.length, max: budget.maxSlides, message: 'The PowerPoint deck contains too many slides.' });
    checkInputs({ inputs: slideInputs(model), budget });
    return writeBounded({ mime, format: 'PowerPoint deck', budget, encode: () => encodeDeck(model, options) }, options);
  },
};
