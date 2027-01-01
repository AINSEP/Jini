import JSZip from 'jszip';
import { FileProcessingError, type FileExtractor, type FileOperationOptions, type FileReadLimits } from '../base/contracts.js';
import { pageText } from '../base/content.js';
import { resolveLimits } from '../base/limits.js';
import { guardOfficeArchive } from '../base/office-archive.js';
import { matchesDocxRaster } from './docx-html.js';
import { childAt, descendants, isFalse, type XmlElement } from './office-xml.js';
import { createPartLoader, linkedPart, listedParts, type LoadPart, type PptxPart } from './pptx-package.js';
import { paletteOf, placedShapes, placeholderOf, readSurface, textStyle, themeColors, type Palette, type PptxSurface, type PptxTextStyle } from './pptx-shapes.js';
import { describePptx } from './pptx-text.js';

export type { PptxBox, PptxShape, PptxSurface, PptxTextAlign, PptxTextStyle } from './pptx-shapes.js';

export interface PptxLayout extends PptxSurface { readonly name?: string; readonly key?: string }

export interface PptxTheme extends PptxSurface {
  readonly name?: string;
  /** Hex colors by theme slot, such as `dk1`, `lt1` and `accent1`. */
  readonly colors: Readonly<Record<string, string>>;
  readonly fonts: { readonly heading?: string; readonly body?: string };
  readonly titleStyle?: PptxTextStyle;
  readonly bodyStyle?: PptxTextStyle;
  readonly layouts: readonly PptxLayout[];
}

export interface PptxSlideContent extends PptxSurface {
  readonly layout?: string;
  readonly layoutKey?: string;
  readonly hidden: boolean;
  readonly notes: readonly string[];
}

export interface PptxImage { readonly path: string; readonly mime: string; readonly bytes: Uint8Array }

/** A presentation as neutral data. Names and text come from the file, so treat them as untrusted. */
export interface PptxPresentation {
  /** Slide size in points. */
  readonly size: { readonly width: number; readonly height: number };
  readonly themes: readonly PptxTheme[];
  readonly slides: readonly PptxSlideContent[];
  /** Embedded PNG, JPEG, GIF and WebP pictures whose bytes match their type. */
  readonly images: readonly PptxImage[];
}

type Scope = {
  readonly size: { width: number; height: number };
  readonly load: LoadPart;
  /** Paths of the masters, layouts, slides and notes read so far. */
  readonly claimed: Set<string>;
  /** Colors by path of the master, which many slides share. */
  readonly palettes: Map<string, Palette>;
};

const emuPerPoint = 12_700;
const rasterMimes: ReadonlyMap<string, string> = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp'],
]);

function layoutName(layout: PptxPart | undefined): { name?: string } {
  const name = childAt({ element: layout?.root, path: ['cSld'] })?.attributes.name;
  return name ? { name } : {};
}

function readFonts(theme: PptxPart | undefined): PptxTheme['fonts'] {
  const face = (use: string) => childAt({ element: theme?.root, path: ['themeElements', 'fontScheme', use, 'latin'] })?.attributes.typeface;
  const heading = face('majorFont');
  const body = face('minorFont');
  return { ...(heading && { heading }), ...(body && { body }) };
}

function masterStyles({ master, palette }: { master: PptxPart; palette: Palette }): Pick<PptxTheme, 'titleStyle' | 'bodyStyle'> {
  const read = (name: string) => textStyle({ style: childAt({ element: master.root, path: ['txStyles', name, 'lvl1pPr', 'defRPr'] }), palette });
  const titleStyle = read('titleStyle');
  const bodyStyle = read('bodyStyle');
  return { ...(titleStyle && { titleStyle }), ...(bodyStyle && { bodyStyle }) };
}

async function readTheme({ master, size, load, claimed, palettes }: Scope & { master: PptxPart }): Promise<PptxTheme> {
  const theme = await linkedPart({ part: master, type: 'theme', load });
  const palette = paletteOf({ theme, master });
  palettes.set(master.path, palette);
  const layouts = await listedParts({ part: master, list: 'sldLayoutIdLst', load, claimed });
  const name = theme?.root.attributes.name;
  return { ...(name && { name }), colors: Object.fromEntries(themeColors(theme)), fonts: readFonts(theme), ...masterStyles({ master, palette }),
    ...readSurface({ part: master, size, palette }), layouts: layouts.map(part => ({ ...layoutName(part), key: part.path, ...readSurface({ part, size, palette }) })) };
}

// Notes use line breaks and blank paragraphs to separate cues, including breaks inside a single run.
function noteLines(element: XmlElement): string[] {
  const lines = descendants({ element, name: 'p' }).flatMap(paragraph => {
    const text = paragraph.children.map(run =>
      run.name === 'br' ? '\n' : childAt({ element: run, path: ['t'] })?.text ?? '').join('');
    return text.split(/\r\n?|\n/u);
  });
  return lines.some(line => line.trim()) ? lines : [];
}

async function readNotes({ slide, load, claimed }: Scope & { slide: PptxPart }): Promise<string[]> {
  const notes = await linkedPart({ part: slide, type: 'notesSlide', load });
  // A notes page belongs to one slide.
  if (!notes || claimed.has(notes.path)) return [];
  claimed.add(notes.path);
  // A notes page also repeats the slide picture and number. Only its text placeholder holds notes.
  return placedShapes(childAt({ element: notes.root, path: ['cSld', 'spTree'] }))
    .filter(({ shape }) => placeholderOf(shape) === 'text').flatMap(({ shape }) => noteLines(shape));
}

async function readSlide({ slide, ...scope }: Scope & { slide: PptxPart }): Promise<PptxSlideContent> {
  const { size, load, palettes } = scope;
  const layout = await linkedPart({ part: slide, type: 'slideLayout', load });
  const master = await linkedPart({ part: layout, type: 'slideMaster', load });
  const palette = palettes.get(master?.path ?? '') ?? new Map<string, string>();
  const { name } = layoutName(layout);
  return { ...(name && { layout: name }), ...(layout && { layoutKey: layout.path }), hidden: isFalse(slide.root.attributes.show), ...readSurface({ part: slide, size, palette }), notes: await readNotes({ slide, ...scope }) };
}

function slideSize(presentation: PptxPart): { width: number; height: number } {
  const { cx, cy } = childAt({ element: presentation.root, path: ['sldSz'] })?.attributes ?? {};
  // Positions are divided by the size, so an invalid one falls back to PowerPoint's widescreen default.
  return Number(cx) > 0 && Number(cy) > 0 ? { width: Number(cx), height: Number(cy) } : { width: 12_192_000, height: 6_858_000 };
}

async function readImages({ zip, surfaces }: { zip: JSZip; surfaces: readonly PptxSurface[] }, { signal }: FileOperationOptions): Promise<PptxImage[]> {
  const paths = new Set(surfaces.flatMap(({ backgroundImage, shapes }) => [backgroundImage, ...shapes.map(({ image }) => image)]));
  const images: PptxImage[] = [];
  for (const path of paths) {
    signal?.throwIfAborted();
    const mime = rasterMimes.get(path?.split('.').at(-1)?.toLowerCase() ?? '');
    const bytes = mime && await zip.file(path!)?.async('nodebuffer');
    if (bytes && matchesDocxRaster({ bytes, mime: mime! })) images.push({ path: path!, mime: mime!, bytes });
  }
  return images;
}

type Pictured = 'backgroundImage' | 'shapes';

/** Drop links to pictures that were left out, such as SVG or EMF drawings. */
function withImages<Surface extends PptxSurface>({ surface, paths }: { surface: Surface; paths: ReadonlySet<string> }): Omit<Surface, Pictured> & Pick<PptxSurface, Pictured> {
  const { backgroundImage, shapes, ...rest } = surface;
  return { ...rest, ...(backgroundImage && paths.has(backgroundImage) && { backgroundImage }),
    shapes: shapes.map(({ image, ...shape }) => ({ ...shape, ...(image && paths.has(image) && { image }) })) };
}

async function readPresentation(zip: JSZip, { signal }: FileOperationOptions): Promise<PptxPresentation> {
  const load = createPartLoader({ zip }, { signal });
  const presentation = (await load({ path: 'ppt/presentation.xml' }))!;
  const size = slideSize(presentation);
  const scope: Scope = { size, load, claimed: new Set(), palettes: new Map() };
  const themes: PptxTheme[] = [];
  const slides: PptxSlideContent[] = [];
  for (const master of await listedParts({ part: presentation, list: 'sldMasterIdLst', ...scope })) {
    themes.push(await readTheme({ master, ...scope }));
  }
  for (const slide of await listedParts({ part: presentation, list: 'sldIdLst', ...scope })) {
    slides.push(await readSlide({ slide, ...scope }));
  }
  const images = await readImages({ zip, surfaces: [...themes, ...themes.flatMap(theme => theme.layouts), ...slides] }, { signal });
  const paths = new Set(images.map(({ path }) => path));
  return { size: { width: Math.round(size.width / emuPerPoint), height: Math.round(size.height / emuPerPoint) },
    themes: themes.map(theme => ({ ...withImages({ surface: theme, paths }), layouts: theme.layouts.map(surface => withImages({ surface, paths })) })),
    slides: slides.map(surface => withImages({ surface, paths })), images };
}

/** Read slides, speaker notes, theme, layouts and pictures of a .pptx or .potx file. */
export async function readPptx(
  { bytes, limits }: { bytes: Uint8Array; limits?: Partial<FileReadLimits> },
  { signal }: FileOperationOptions = {},
): Promise<PptxPresentation> {
  const checked = await guardOfficeArchive({ bytes, limits: resolveLimits(limits ?? {}), format: 'pptx' }, { signal });
  try {
    return await readPresentation(await JSZip.loadAsync(checked), { signal });
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof FileProcessingError) throw cause;
    throw new FileProcessingError({ code: 'denied', message: 'Could not read the PowerPoint file.', cause });
  }
}

export const pptxExtractor: FileExtractor = {
  types: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.openxmlformats-officedocument.presentationml.template'],
  async extract({ bytes, limits }, { signal, cursor = 0 } = {}) {
    return pageText({ text: describePptx(await readPptx({ bytes, limits }, { signal })), offset: cursor, limits });
  },
};
