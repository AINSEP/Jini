import type PptxGenJS from 'pptxgenjs';
import { loadEngine } from '../base/optional-engine.js';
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
type SlideImage = Frame & EmbeddedImage & { readonly altText?: string };
type SlideShape = Frame & {
  readonly shape: 'rect' | 'roundRect' | 'ellipse' | 'line';
  readonly fill?: string;
  readonly stroke?: string;
};
export type PptxGraphic = { readonly kind: 'text' } & SlideText
  | { readonly kind: 'image' } & SlideImage
  | ({ readonly kind: 'rectangle'; readonly color: string } & Frame);

export interface PptxSlide {
  readonly title?: string;
  readonly text?: readonly SlideText[];
  readonly images?: readonly SlideImage[];
  readonly shapes?: readonly SlideShape[];
  readonly background?: string;
  readonly notes?: string;
  /** Graphics in back-to-front order, positioned in inches. Drawn above shapes, text and images. */
  readonly graphics?: readonly PptxGraphic[];
}

export interface PptxDocument {
  /** Custom slide dimensions in inches. */
  readonly canvas?: { readonly width: number; readonly height: number };
  readonly title?: string;
  readonly slides: readonly PptxSlide[];
}

export interface PptxDeck extends PptxDocument {
  readonly subject?: string;
  readonly author?: string;
}

const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function asDeck(document: readonly PptxSlide[] | PptxDocument | PptxDeck): PptxDeck {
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

function* textInputs({ text, fontFace, color }: SlideText): Iterable<string> {
  yield text;
  yield* providedText([fontFace, color]);
}

function* imageInputs({ bytes, altText }: SlideImage): Iterable<string | Uint8Array> {
  yield bytes;
  yield* providedText([altText]);
}

function* graphicInputs(graphics: readonly PptxGraphic[]): Iterable<string | Uint8Array> {
  for (const graphic of graphics) {
    switch (graphic.kind) {
      case 'text': yield* textInputs(graphic); break;
      case 'image': yield* imageInputs(graphic); break;
      // Rectangles consume a block even though they carry no text or image data.
      case 'rectangle': yield ''; break;
    }
  }
}

function* pageInputs(slide: PptxSlide): Iterable<string | Uint8Array> {
  yield slide.title ?? '';
  yield slide.notes ?? '';
  yield* providedText([slide.background]);
  for (const block of slide.text ?? []) yield* textInputs(block);
  for (const image of slide.images ?? []) yield* imageInputs(image);
  for (const { shape, fill, stroke } of slide.shapes ?? []) {
    yield shape;
    yield* providedText([fill, stroke]);
  }
  yield* graphicInputs(slide.graphics ?? []);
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

type Slide = ReturnType<PptxGenJS['addSlide']>;

function layoutOptions(positioned: boolean, wrap: boolean | undefined) {
  // A rendered text line already has its own frame. Office must keep its baseline and width.
  if (positioned) return { margin: 0, valign: 'middle' as const, wrap: wrap ?? false };
  return wrap === undefined ? {} : { wrap };
}

function textOptions({ fontFace, fontSize, bold, italic, color, align, wrap, ...frame }: Omit<SlideText, 'text'>, positioned: boolean) {
  return {
    ...position(frame),
    ...(fontSize === undefined ? {} : { fontSize }),
    ...(bold === undefined ? {} : { bold }),
    ...(italic === undefined ? {} : { italic }),
    ...(align === undefined ? {} : { align }),
    ...(fontFace === undefined ? {} : { fontFace: fontName(fontFace) }),
    ...(color === undefined ? {} : { color: rgb(color) }),
    ...layoutOptions(positioned, wrap),
  };
}

function addText(page: Slide, { text, ...style }: SlideText, positioned: boolean): void {
  page.addText(text, textOptions(style, positioned));
}

function imageBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  // Keep each spread bounded for large images and align chunks on base64 groups.
  const chunkSize = 12 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return chunks.join('');
}

function addImage(page: Slide, { bytes, type, altText, ...frame }: SlideImage): void {
  const data = `data:image/${type === 'jpeg' ? 'jpeg' : 'png'};base64,${imageBase64(bytes)}`;
  // Forward only supported properties so callers cannot trigger the SDK’s path-based image loader.
  page.addImage({ ...position(frame), data, ...(altText === undefined ? {} : { altText }) });
}

function shapeLine(shape: SlideShape['shape'], stroke: string | undefined) {
  if (stroke !== undefined) return { color: rgb(stroke) };
  // A fill-only shape should have no visible border. Lines need a visible default.
  return shape === 'line' ? { color: '000000' } : { transparency: 100 };
}

function addShapes({ deck, page, shapes }: { deck: PptxGenJS; page: Slide; shapes: readonly SlideShape[] }): void {
  for (const { shape, fill, stroke, ...frame } of shapes) {
    if (!shapesAllowed.includes(shape)) throw new FileProcessingError({ code: 'denied', message: 'The PowerPoint shape type is unsupported.' });
    page.addShape(deck.ShapeType[shape], {
      ...position(frame),
      ...(fill === undefined ? {} : { fill: { color: rgb(fill) } }),
      line: shapeLine(shape, stroke),
    });
  }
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
      page.addShape(deck.ShapeType.rect, { ...position(graphic), line: { transparency: 100 }, fill: { color: rgb(graphic.color) } });
      break;
    }
  }
}

function setTitle(page: Slide, title: string | undefined, width: number): void {
  if (title !== undefined) page.addText(title, { x: 0.5, y: 0.3, w: width, h: 0.8, bold: true, fontSize: 28 });
}

function addSlideContent({ deck, page, slide }: { deck: PptxGenJS; page: Slide; slide: PptxSlide }): void {
  for (const block of slide.text ?? []) addText(page, block, false);
  for (const image of slide.images ?? []) addImage(page, image);
  for (const graphic of slide.graphics ?? []) addGraphic(deck, page, graphic);
}

function addSlide({ deck, slide, width }: { deck: PptxGenJS; slide: PptxSlide; width: number }): void {
  const page = deck.addSlide();
  // Draw shapes first so they can serve as backgrounds behind the editable text.
  addShapes({ deck, page, shapes: slide.shapes ?? [] });
  if (slide.background !== undefined) page.background = { color: rgb(slide.background) };
  setTitle(page, slide.title, width);
  addSlideContent({ deck, page, slide });
  if (slide.notes !== undefined) page.addNotes(slide.notes);
}

function applyCanvas(deck: PptxGenJS, canvas: PptxDocument['canvas']): void {
  // Keep legacy decks on the original layout unless the caller supplies dimensions.
  if (canvas === undefined) {
    deck.layout = 'LAYOUT_WIDE';
    return;
  }
  // PowerPoint stores slide dimensions in EMUs and accepts sizes from one to 56 inches.
  if (![canvas.width, canvas.height].every(size => Number.isFinite(size) && size >= 1 && size <= 56)) {
    throw new FileProcessingError({ code: 'denied', message: 'PowerPoint canvas dimensions must be between 1 and 56 inches.' });
  }
  deck.defineLayout({ name: 'CUSTOM', width: canvas.width, height: canvas.height });
  deck.layout = 'CUSTOM';
}

async function encodeDeck(document: PptxDeck, { signal }: FileOperationOptions): Promise<Uint8Array> {
  const { default: Presentation } = await loadEngine(() => import('pptxgenjs'), 'pptxgenjs');
  const deck = new Presentation();
  applyCanvas(deck, document.canvas);
  // The library supplies metadata defaults. Only override fields the caller provides;
  // a deck with a title and no subject reuses the title as its subject.
  if (document.title !== undefined) deck.title = document.title;
  const subject = document.subject ?? document.title;
  if (subject !== undefined) deck.subject = subject;
  if (document.author !== undefined) deck.author = document.author;
  for (const slide of document.slides) {
    signal?.throwIfAborted();
    addSlide({ deck, slide, width: document.canvas ? Math.max(0.1, document.canvas.width - 1) : 12.3 });
  }
  return new Uint8Array(await deck.write({ outputType: 'arraybuffer', compression: true }) as ArrayBuffer);
}

export const pptxExporter: FileExporter<readonly PptxSlide[] | PptxDocument | PptxDeck> = {
  types: [mime],
  async write({ document, limits }, options = {}): Promise<WrittenFile> {
    const budget = writeBudget(limits);
    const deck = asDeck(document);
    requireWithin({ count: deck.slides.length, max: budget.maxSlides, message: 'The PowerPoint deck contains too many slides.' });
    checkInputs({ inputs: slideInputs(deck), budget });
    return writeBounded({ mime, format: 'PowerPoint deck', budget, encode: () => encodeDeck(deck, options) }, options);
  },
};
