import PptxGenJS from 'pptxgenjs';
import { type FileExporter, type FileOperationOptions, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget, type EmbeddedImage } from './limits.js';

type Frame = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
type SlideText = Frame & {
  readonly text: string;
  readonly fontFace?: string;
  readonly fontSize?: number;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly color?: string;
  readonly align?: 'left' | 'center' | 'right';
  readonly wrap?: boolean;
};
type SlideShape = Frame & {
  readonly shape: 'rect' | 'roundRect' | 'ellipse' | 'line';
  readonly fill?: string;
  readonly stroke?: string;
};
export interface PptxSlide {
  readonly title?: string;
  readonly text?: readonly SlideText[];
  readonly images?: readonly (Frame & EmbeddedImage & { readonly altText?: string })[];
  readonly shapes?: readonly SlideShape[];
  readonly background?: string;
  readonly notes?: string;
}

export interface PptxDeck {
  readonly slides: readonly PptxSlide[];
  readonly title?: string;
  readonly subject?: string;
  readonly author?: string;
}

const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function asDeck(document: readonly PptxSlide[] | PptxDeck): PptxDeck {
  return 'slides' in document ? document : { slides: document };
}

function* slideInputs(deck: PptxDeck): Iterable<string | Uint8Array> {
  yield* providedText([deck.title, deck.subject, deck.author]);
  for (const slide of deck.slides) yield* pageInputs(slide);
}

function* providedText(values: readonly (string | undefined)[]): Iterable<string> {
  for (const text of values) {
    if (text !== undefined) yield text;
  }
}

function* pageInputs(slide: PptxSlide): Iterable<string | Uint8Array> {
  yield slide.title ?? '';
  yield slide.notes ?? '';
  yield* providedText([slide.background]);
  for (const { text, fontFace, color } of slide.text ?? []) {
    yield text;
    yield* providedText([fontFace, color]);
  }
  for (const { bytes, altText } of slide.images ?? []) {
    yield bytes;
    yield* providedText([altText]);
  }
  for (const { shape, fill, stroke } of slide.shapes ?? []) {
    yield shape;
    yield* providedText([fill, stroke]);
  }
}

function addShapes({ deck, page, shapes }: {
  deck: PptxGenJS;
  page: ReturnType<PptxGenJS['addSlide']>;
  shapes: NonNullable<PptxSlide['shapes']>;
}): void {
  for (const { shape, fill, stroke, ...frame } of shapes) {
    page.addShape(deck.ShapeType[shape], {
      ...frame,
      ...(fill === undefined ? {} : { fill: { color: fill } }),
      // A fill-only shape should have no visible border. Lines need a visible default.
      line: shape === 'line' ? { color: stroke ?? '000000' } : { color: stroke ?? '000000', transparency: stroke === undefined ? 100 : 0 },
    });
  }
}

function addSlide({ deck, slide }: { deck: PptxGenJS; slide: PptxSlide }): void {
  const page = deck.addSlide();
  // Draw shapes first so they can serve as backgrounds behind the editable text.
  addShapes({ deck, page, shapes: slide.shapes ?? [] });
  if (slide.background !== undefined) page.background = { color: slide.background };
  if (slide.title !== undefined) page.addText(slide.title, { x: 0.5, y: 0.3, w: 12.3, h: 0.8, bold: true, fontSize: 28 });
  for (const { text, ...options } of slide.text ?? []) page.addText(text, options);
  for (const { bytes, type, ...options } of slide.images ?? []) {
    const data = `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`;
    page.addImage({ ...options, data });
  }
  if (slide.notes !== undefined) page.addNotes(slide.notes);
}

async function encodeDeck(document: PptxDeck, { signal }: FileOperationOptions): Promise<Uint8Array> {
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  // The library supplies metadata defaults. Only override fields the caller provides.
  if (document.title !== undefined) deck.title = document.title;
  if (document.subject !== undefined) deck.subject = document.subject;
  if (document.author !== undefined) deck.author = document.author;
  for (const slide of document.slides) {
    signal?.throwIfAborted();
    addSlide({ deck, slide });
  }
  return await deck.write({ outputType: 'nodebuffer', compression: true }) as Buffer;
}

export const pptxExporter: FileExporter<readonly PptxSlide[] | PptxDeck> = {
  types: [mime],
  async write({ document, limits }, options = {}): Promise<WrittenFile> {
    const budget = writeBudget(limits);
    const deck = asDeck(document);
    requireWithin({ count: deck.slides.length, max: budget.maxSlides, message: 'The PowerPoint deck contains too many slides.' });
    checkInputs({ inputs: slideInputs(deck), budget });
    return writeBounded({ mime, format: 'PowerPoint deck', budget, encode: () => encodeDeck(deck, options) }, options);
  },
};
