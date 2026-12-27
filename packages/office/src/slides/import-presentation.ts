import { OfficeError } from '../core/errors.js';
import { deckCreate, libraryAsset, maxSlideHtml, slideSize, type SlideContent } from './schema.js';
import { escapeHtml } from './slide-html.js';
import type { DeckStore } from './store.js';

type Box = { x: number; y: number; width: number; height: number };
type Align = 'left' | 'center' | 'right' | 'justify';
type TextStyle = { points?: number; bold?: boolean; color?: string; font?: string };
type Shape = {
  kind: 'shape' | 'picture' | 'table' | 'chart' | 'graphic';
  placeholder?: string;
  box?: Box;
  fill?: string;
  style?: TextStyle;
  text: readonly string[];
  align?: readonly (Align | null)[];
  image?: string;
};
type Surface = { background?: string; backgroundImage?: string; shapes: readonly Shape[] };
type Layout = Surface & { name?: string; key?: string };
type Theme = Surface & { fonts: { heading?: string; body?: string }; titleStyle?: TextStyle; bodyStyle?: TextStyle; layouts: readonly Layout[] };
type Slide = Surface & { layout?: string; layoutKey?: string; hidden?: boolean; notes: readonly string[] };
type Picture = { path: string; mime: string; bytes: Uint8Array };

/** structural contract for an injected presentation reader. Dimensions are in points and boxes in percent. */
export interface PresentationSource {
  size: { width: number; height: number };
  themes: readonly Theme[];
  slides: readonly Slide[];
  images: readonly Picture[];
}

/**
 * `hiddenSlides` counts slides hidden in the source that the deck shows, since decks have no hidden slides.
 * `tables` counts tables that became plain paragraphs.
 */
export interface DeckImportCounts {
  charts: number; drawings: number; pictures: number; hiddenSlides?: number | undefined; tables?: number | undefined;
}
export type DeckImportResult = { id: string; slug?: string; title: string; omitted: DeckImportCounts };

export interface DeckImportPort<Context> {
  /** Resolve a user or chat reference with the host's normal permission checks. */
  open(source: string, context: Context): Promise<{ name: string; bytes: Uint8Array }>;
  read(input: { bytes: Uint8Array }, options?: { signal?: AbortSignal | undefined }): Promise<PresentationSource>;
  /** Save the pictures as one batch, returning a Library reference for each input in order. */
  savePictures(pictures: readonly Picture[], context: Context): Promise<readonly string[]>;
}

const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const placeholderReference = 'LIB:00000000-0000-4000-8000-000000000000';

function hex(value = '') {
  return /^#[\da-f]{6}$/iu.exec(value.trim().replace(/ \((?:lighter|darker)\)$/u, ''))?.[0];
}

function background(value?: string) {
  const colors = value?.split(' to ').map(hex).filter(Boolean);
  if (!colors?.length) return '';
  return colors.length === 1 ? 'background:' + colors[0] : 'background:linear-gradient(90deg,' + colors.join(',') + ')';
}

function face(value = '') {
  const cleaned = value.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 80);
  return cleaned ? 'font-family:' + cleaned : '';
}

function textCss(style: TextStyle, scale: number) {
  const color = hex(style.color);
  const points = style.points;
  return [
    color && 'color:' + color,
    Number.isFinite(points) && points! > 0 && 'font-size:' + Math.min(960, points! * scale) + 'px',
    style.bold && 'font-weight:bold',
    face(style.font),
  ].filter(Boolean).join(';');
}

function textHtml(value: string) {
  // A literal reference in a paragraph stays text when the preview resolves picture references.
  return escapeHtml(value).replace(/LIB:/giu, prefix => '<span>' + prefix.slice(0, -1) + '</span>:');
}

function position(box: Box) {
  const percentage = (value: number) => (Number.isFinite(value) ? Math.max(-1000, Math.min(1000, value)) : 0) + '%';
  return 'position:absolute;left:' + percentage(box.x) + ';top:' + percentage(box.y) +
    ';width:' + percentage(box.width) + ';height:' + percentage(box.height) + ';overflow:hidden';
}

function paragraph({ text, align, index }: { text: string; align: Shape['align']; index: number }) {
  const direction = align?.[index];
  const css = direction && ['left', 'center', 'right', 'justify'].includes(direction) ? 'text-align:' + direction : '';
  return '<p style="margin:0;' + css + '">' + textHtml(text) + '</p>';
}

function picture(reference: string, cover = false) {
  return '<img alt="" src="' + reference + '" style="display:block;width:100%;height:100%;object-fit:' + (cover ? 'cover' : 'contain') + '">';
}

function placeholderKind(placeholder = '') {
  return placeholder === 'content' ? 'text' : placeholder;
}

function parentShape(surface: Surface | undefined, kind: string, index: number) {
  return surface?.shapes.filter(shape => placeholderKind(shape.placeholder) === kind)[index];
}

function themeText(theme: Theme | undefined, title: boolean) {
  const font = title ? theme?.fonts.heading : theme?.fonts.body;
  return { ...(font && { font }), ...(title ? theme?.titleStyle : theme?.bodyStyle) };
}

function inheritedShape(shape: Shape, theme: Theme | undefined, layout: Layout | undefined, seen: Map<string, number>): Shape {
  const kind = placeholderKind(shape.placeholder);
  if (!kind) return shape;
  const index = seen.get(kind) ?? 0;
  seen.set(kind, index + 1);
  const master = parentShape(theme, kind, index);
  const parent = parentShape(layout, kind, index);
  const defaults = themeText(theme, kind === 'title');
  const style = { ...defaults, ...master?.style, ...parent?.style, ...shape.style };
  const align = shape.text.map((_, i) => shape.align?.[i] ?? parent?.align?.[i] ?? master?.align?.[i] ?? null);
  return { ...master, ...parent, ...shape, style, align };
}

function templates(source: PresentationSource, slide: Slide) {
  for (const theme of source.themes) {
    const layout = theme.layouts.find(layout => slide.layoutKey ? layout.key === slide.layoutKey : slide.layout && layout.name === slide.layout);
    if (layout) return { theme, layout };
  }
  return { theme: source.themes[0], layout: undefined };
}

type Scene = { image(path: string): string | undefined; omitted: DeckImportCounts; scale: number; width: number; height: number };

function slideFrame(body: string, scene: Scene, font?: string) {
  const positionCss = position({ x: (100 - scene.width) / 2, y: (100 - scene.height) / 2, width: scene.width, height: scene.height });
  return '<div style="' + positionCss + ';font-size:24px;' + face(font) + '">' + body + '</div>';
}

function shapePicture(scene: Scene, shape: Shape) {
  if (!shape.image && shape.kind !== 'picture' && shape.fill !== 'picture') return '';
  const reference = shape.image && scene.image(shape.image);
  if (reference) return picture(reference);
  scene.omitted.pictures++;
  return '';
}

function renderShape(scene: Scene, shape: Shape, order: number) {
  if (shape.kind === 'chart') { scene.omitted.charts++; return ''; }
  if (shape.kind === 'graphic') { scene.omitted.drawings++; return ''; }
  if (shape.kind === 'table') scene.omitted.tables = (scene.omitted.tables ?? 0) + 1;
  const img = shapePicture(scene, shape);
  const fill = background(shape.fill);
  const text = shape.text.map((text, index) => paragraph({ text, align: shape.align, index })).join('');
  if (!text && !fill && !img) return '';
  const css = [shape.box ? position(shape.box) : 'position:relative', 'z-index:' + order, fill, textCss(shape.style ?? {}, scene.scale)].filter(Boolean).join(';');
  return '<div style="' + css + '">' + img + text + '</div>';
}

function renderBackground(scene: Scene, surface?: Surface) {
  if (!surface) return '';
  const css = background(surface.background);
  const reference = surface.backgroundImage && scene.image(surface.backgroundImage);
  if (!reference && (surface.backgroundImage || surface.background === 'picture')) scene.omitted.pictures++;
  const fill = reference ? picture(reference, true) : '';
  return '<div style="position:absolute;inset:0;' + css + '">' + fill + '</div>';
}

function renderLayer(scene: Scene, shapes: readonly Shape[]) {
  const positioned: string[] = [];
  const stacked: string[] = [];
  for (const [order, shape] of shapes.entries()) {
    const markup = renderShape(scene, shape, order + 1);
    if (markup) (shape.box ? positioned : stacked).push(markup);
  }
  return positioned.join('') + (stacked.length ? '<div style="position:absolute;left:5%;top:5%;width:90%">' + stacked.join('') + '</div>' : '');
}

function slideTitle(shapes: readonly Shape[], number: number) {
  const read = (shape: Shape) => shape.text.join(' ').trim();
  const heading = shapes.filter(shape => shape.placeholder === 'title').map(read).find(Boolean);
  // Some files leave the title placeholder blank or use a regular text box as the heading.
  const firstText = shapes.flatMap(shape => shape.text).map(text => text.trim()).find(Boolean);
  return (heading ?? firstText ?? `Slide ${number}`).slice(0, 120);
}

function slideContent(scene: Scene, source: PresentationSource, slide: Slide, number: number): SlideContent {
  const { theme, layout } = templates(source, slide);
  const backing = [slide, layout, theme].find(surface => surface?.background || surface?.backgroundImage);
  const seen = new Map<string, number>();
  const templateShapes = [theme, layout].flatMap(surface => surface?.shapes.filter(shape => !shape.placeholder) ?? []);
  const ownShapes = slide.shapes.map(shape => inheritedShape(shape, theme, layout, seen));
  const html = slideFrame(renderBackground(scene, backing) + renderLayer(scene, [...templateShapes, ...ownShapes]), scene, theme?.fonts.body);
  if (html.length > maxSlideHtml) throw new OfficeError('invalid-data', 'An imported slide exceeds the slide size limit.');
  const title = slideTitle(slide.shapes, number);
  return { layout: 'html', html, title, notes: slide.notes.join('\n').slice(0, 6000), chrome: false, footnote: '', section: '' };
}

/** Convert a presentation without reading, saving, or linking files. */
export function convertPresentation(source: PresentationSource, references: ReadonlyMap<string, string> = new Map()) {
  const supported = new Set(source.images.filter(image => imageTypes.includes(image.mime)).map(({ path }) => path));
  const omitted: DeckImportCounts = { charts: 0, drawings: 0, pictures: 0 };
  const used = new Set<string>();
  const image = (path: string) => {
    if (!supported.has(path)) return undefined;
    used.add(path);
    const reference = references.get(path) ?? placeholderReference;
    if (!libraryAsset.safeParse(reference).success) throw new OfficeError('bad-format', 'The imported picture reference is invalid.');
    return reference;
  };
  const { width, height } = source.size;
  const scale = Math.min(slideSize.width / width, slideSize.height / height);
  if (!Number.isFinite(scale) || !(width > 0 && height > 0)) throw new OfficeError('bad-format', 'The presentation has an invalid slide size.');
  const scene = { image, omitted, scale, width: scale * width / slideSize.width * 100, height: scale * height / slideSize.height * 100 };
  const slides = source.slides.map((slide, index) => slideContent(scene, source, slide, index + 1));
  const hiddenSlides = source.slides.filter(slide => slide.hidden).length;
  if (hiddenSlides) omitted.hiddenSlides = hiddenSlides;
  return { slides, omitted, pictures: source.images.filter(({ path }) => used.has(path)) };
}

function deckInput(name: string, slides: SlideContent[]) {
  const title = name.replace(/\.(?:pptx|potx)$/iu, '').trim().slice(0, 120);
  const parsed = deckCreate.safeParse({ title, slides });
  if (!parsed.success) throw new OfficeError('invalid-data', 'Choose a named presentation with at least one slide.');
  return parsed.data;
}

/** The archive reader speaks of ZIP parts, which means nothing to someone who chose a presentation. */
function readFailure(error: unknown): never {
  if (error instanceof Error && error.message.startsWith('The Office ZIP ')) {
    throw new OfficeError('bad-format', 'This is not a PowerPoint file, or the file is damaged.', { cause: error });
  }
  throw error;
}

export async function importPresentation<Context>(
  { name, bytes, port, store, context, signal }: {
    name: string; bytes: Uint8Array; port: DeckImportPort<Context>; store: DeckStore; context: Context; signal?: AbortSignal | undefined;
  },
): Promise<DeckImportResult> {
  const source = await port.read({ bytes }, { signal }).catch(readFailure);
  const planned = convertPresentation(source);
  const input = deckInput(name, planned.slides);
  // Both the count and the full content are checked before the host saves any assets.
  store.validateCreate(input);
  signal?.throwIfAborted();
  if (planned.pictures.length) {
    const references = await port.savePictures(planned.pictures, context);
    if (references.length !== planned.pictures.length) throw new OfficeError('io-failed', 'Could not save all imported pictures.');
    const byPath = new Map(planned.pictures.map(({ path }, index) => [path, references[index]!]));
    input.slides = convertPresentation(source, byPath).slides;
  }
  const deck = store.create(input);
  return { id: deck.id, ...(deck.slug && { slug: deck.slug }), title: deck.title, omitted: planned.omitted };
}
