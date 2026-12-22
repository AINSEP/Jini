import type { SlideAssetReader } from './ports.js';
import { deckExportMime, type DeckExportFormat, type SlideContent, type SlideDeck } from '../../slides.js';
import type PptxGenJS from 'pptxgenjs';
import { assetKey, readAsset } from './slide-assets.js';
import { drawScene, makeScene, slideFont, slideHeight, slideWidth } from './slide-design.js';

export type ExportFormat = DeckExportFormat;
// NodeNext and the renderer's bundler resolution model the package default differently.
type PptxConstructor = typeof PptxGenJS extends { default: infer Constructor } ? Constructor : typeof PptxGenJS;

function catalogSlideAssetFailure(index: number, error: unknown) {
  const cause = error instanceof Error ? error.message : 'Could not load its Library asset.';
  return `Slide ${index + 1} · ${cause}`;
}

function prepareExport(assets: SlideAssetReader, deck: SlideDeck) {
  const canvas = document.createElement('canvas');
  canvas.width = slideWidth;
  canvas.height = slideHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Slide rendering is unavailable.');
  const cached = new Map<string, ReturnType<typeof readAsset>>();
  const scene = async ({ content }: SlideDeck['slides'][number], index: number) => {
    const key = assetKey(content);
    let asset = cached.get(key);
    if (!asset) {
      asset = readAsset(assets, key);
      cached.set(key, asset);
    }
    try { return makeScene(context, content, deck.theme, await asset); }
    catch (error) { throw new Error(catalogSlideAssetFailure(index, error), { cause: error }); }
  };
  return { canvas, scene };
}

async function exportPdf(assets: SlideAssetReader, deck: SlideDeck) {
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.setTitle(deck.title);
  const { canvas, scene } = prepareExport(assets, deck);
  for (const [index, slide] of deck.slides.entries()) {
    drawScene(await scene(slide, index));
    const image = await pdf.embedPng(canvas.toDataURL('image/png'));
    const page = pdf.addPage([960, 540]);
    page.drawImage(image, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
  }
  return new Blob([new Uint8Array(await pdf.save())], { type: deckExportMime.pdf });
}

function imageData(image: HTMLImageElement) {
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Slide image rendering is unavailable.');
  context.drawImage(image, 0, 0);
  return canvas.toDataURL('image/jpeg', .9);
}

function slideImageAlt(content: SlideContent) { return content.layout === 'image' ? content.image?.alt : undefined; }

type PptxPage = ReturnType<InstanceType<PptxConstructor>['addSlide']>;
type PptxShapes = InstanceType<PptxConstructor>['ShapeType'];
type Geometry = { x: number; y: number; w: number; h: number };
type Shape = Extract<ReturnType<typeof makeScene>['graphics'][number], { type: 'rect' | 'line' | 'wedge' }>;

function addShape(page: PptxPage, shapes: PptxShapes, geometry: Geometry, shape: Shape) {
  const color = shape.color.slice(1);
  if (shape.type === 'line') {
    page.addShape(shapes.line, { ...geometry, flipV: shape.rising, line: { color, width: 3 } });
    return;
  }
  const paint = { ...geometry, line: { transparency: 100 }, fill: { color, transparency: Math.round((1 - (shape.alpha ?? 1)) * 100) } };
  if (shape.type === 'rect') page.addShape(shapes.rect, paint);
  else if (shape.to - shape.from >= 1 - 1e-9) page.addShape(shapes.ellipse, paint);
  else {
    // PowerPoint measures pie angles clockwise from three o'clock.
    const degrees = (turn: number) => (turn * 360 + 270) % 360;
    page.addShape(shapes.pie, { ...paint, angleRange: [degrees(shape.from), degrees(shape.to)] });
  }
}

function addGraphics(page: PptxPage, shapes: PptxShapes,
  graphics: ReturnType<typeof makeScene>['graphics'], alt?: string) {
  const inches = (pixels: number) => pixels / 96;
  for (const graphic of graphics) {
    const { x, y, w, h } = graphic;
    const geometry = { x: inches(x), y: inches(y), w: inches(w), h: inches(h) };
    if (graphic.type === 'image') {
      page.addImage({ ...geometry, data: imageData(graphic.image), ...(alt && { altText: alt }) });
    } else if (graphic.type !== 'text') {
      addShape(page, shapes, geometry, graphic);
    } else {
      page.addText(graphic.line, { ...geometry, fontFace: slideFont, fontSize: graphic.size * .75, bold: graphic.bold ?? false,
        color: graphic.color.slice(1), align: graphic.align ?? 'left', margin: 0, valign: 'middle', wrap: false });
    }
  }
}

async function exportPptx(assets: SlideAssetReader, deck: SlideDeck) {
  const { default: PowerPoint } = await import('pptxgenjs') as unknown as { default: PptxConstructor };
  const pptx = new PowerPoint();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = deck.title;
  pptx.subject = deck.title;
  const { scene } = prepareExport(assets, deck);
  for (const [index, slide] of deck.slides.entries()) {
    const { background, graphics } = await scene(slide, index);
    const page = pptx.addSlide();
    page.background = { color: background.slice(1) };
    addGraphics(page, pptx.ShapeType, graphics, slideImageAlt(slide.content));
    if (slide.content.notes) page.addNotes(slide.content.notes);
  }
  const blob = await pptx.write({ outputType: 'blob', compression: true }) as Blob;
  return new Blob([blob], { type: deckExportMime.pptx });
}

async function exportPng(assets: SlideAssetReader, deck: SlideDeck, slideId?: string) {
  const index = slideId ? deck.slides.findIndex(({ id }) => id === slideId) : 0;
  const slide = deck.slides[index];
  if (!slide) throw new Error('This slide is unavailable.');
  const { canvas, scene } = prepareExport(assets, deck);
  drawScene(await scene(slide, index));
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('Slide capture returned no image.'));
  }, deckExportMime.png));
}

export function renderDeck(assets: SlideAssetReader, deck: SlideDeck, format: ExportFormat, slideId?: string) {
  if (format === 'png') return exportPng(assets, deck, slideId);
  return format === 'pdf' ? exportPdf(assets, deck) : exportPptx(assets, deck);
}
