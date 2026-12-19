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

const shapesAllowed = ['rect', 'roundRect', 'ellipse', 'line'] as const;

function rgb(value: string): string {
  // The serializer writes color values into XML attributes.
  if (!/^#?[0-9a-f]{6}$/i.test(value)) {
    throw new FileProcessingError({ code: 'denied', message: 'PowerPoint colors must be six-digit RGB hex values.' });
  }
  return value.replace(/^#/, '');
}

function fontName(value: string): string {
  // The slide serializer interpolates font names directly into double-quoted XML attributes.
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function position({ x, y, w, h }: Frame): Frame {
  if (![x, y, w, h].every(Number.isFinite)) {
    throw new FileProcessingError({ code: 'denied', message: 'PowerPoint positions and dimensions must be finite numbers.' });
  }
  return { x, y, w, h };
}

function textOptions({ fontFace, fontSize, bold, italic, color, align, wrap, ...frame }: SlideText) {
  return {
    ...position(frame),
    ...(fontSize === undefined ? {} : { fontSize }),
    ...(bold === undefined ? {} : { bold }),
    ...(italic === undefined ? {} : { italic }),
    ...(align === undefined ? {} : { align }),
    ...(wrap === undefined ? {} : { wrap }),
    ...(fontFace === undefined ? {} : { fontFace: fontName(fontFace) }),
    ...(color === undefined ? {} : { color: rgb(color) }),
  };
}

function shapeLine(shape: SlideShape['shape'], stroke: string | undefined) {
  if (stroke !== undefined) return { color: rgb(stroke) };
  // A fill-only shape should have no visible border. Lines need a visible default.
  return shape === 'line' ? { color: '000000' } : { transparency: 100 };
}

function addShapes({ deck, page, shapes }: {
  deck: PptxGenJS;
  page: ReturnType<PptxGenJS['addSlide']>;
  shapes: NonNullable<PptxSlide['shapes']>;
}): void {
  for (const { shape, fill, stroke, ...frame } of shapes) {
    if (!shapesAllowed.includes(shape)) throw new FileProcessingError({ code: 'denied', message: 'The PowerPoint shape type is unsupported.' });
    page.addShape(deck.ShapeType[shape], {
      ...position(frame),
      ...(fill === undefined ? {} : { fill: { color: rgb(fill) } }),
      line: shapeLine(shape, stroke),
    });
  }
}

function addImages(page: ReturnType<PptxGenJS['addSlide']>, images: NonNullable<PptxSlide['images']>): void {
  for (const { bytes, type, altText, ...frame } of images) {
    const data = `data:image/${type === 'jpeg' ? 'jpeg' : 'png'};base64,${Buffer.from(bytes).toString('base64')}`;
    // Forward only supported properties so callers cannot trigger the SDK’s path-based image loader.
    page.addImage({ ...position(frame), data, ...(altText === undefined ? {} : { altText }) });
  }
}

function addSlide({ deck, slide }: { deck: PptxGenJS; slide: PptxSlide }): void {
  const page = deck.addSlide();
  // Draw shapes first so they can serve as backgrounds behind the editable text.
  addShapes({ deck, page, shapes: slide.shapes ?? [] });
  if (slide.background !== undefined) page.background = { color: rgb(slide.background) };
  if (slide.title !== undefined) page.addText(slide.title, { x: 0.5, y: 0.3, w: 12.3, h: 0.8, bold: true, fontSize: 28 });
  for (const block of slide.text ?? []) page.addText(block.text, textOptions(block));
  addImages(page, slide.images ?? []);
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
