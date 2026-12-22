import JSZip from 'jszip';
import { FileProcessingError, type FileExtractor, type FileOperationOptions, type FileReadLimits } from '../base/contracts.js';
import { pageText } from '../base/content.js';
import { resolveLimits } from '../base/limits.js';
import { guardOfficeArchive } from '../base/office-archive.js';
import { matchesDocxRaster } from './docx-html.js';
import { childAt } from './office-xml.js';
import { createPartLoader, linkedPart, listedParts, type LoadPart, type PptxPart } from './pptx-package.js';
import { paletteOf, paragraphs, placedShapes, placeholderOf, readSurface, textStyle, themeColors, type Palette, type PptxSurface, type PptxTextStyle } from './pptx-shapes.js';
import { describePptx } from './pptx-text.js';

export type { PptxBox, PptxShape, PptxSurface, PptxTextStyle } from './pptx-shapes.js';

export interface PptxLayout extends PptxSurface { readonly name?: string }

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

type Scope = { readonly size: { width: number; height: number }; readonly load: LoadPart; readonly signal?: AbortSignal | undefined };

const emuPerPoint = 12_700;
const rasterMimes: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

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

async function readTheme({ master, size, load }: Scope & { master: PptxPart }): Promise<PptxTheme> {
  const theme = await linkedPart({ part: master, type: 'theme', load });
  const palette = paletteOf({ theme, master });
  const layouts = await listedParts({ part: master, list: 'sldLayoutIdLst', load });
  const name = theme?.root.attributes.name;
  return { ...(name && { name }), colors: Object.fromEntries(themeColors(theme)), fonts: readFonts(theme), ...masterStyles({ master, palette }),
    ...readSurface({ part: master, size, palette }), layouts: layouts.map(part => ({ ...layoutName(part), ...readSurface({ part, size, palette }) })) };
}

async function readNotes({ slide, load }: Scope & { slide: PptxPart }): Promise<string[]> {
  const notes = await linkedPart({ part: slide, type: 'notesSlide', load });
  // A notes page also repeats the slide picture and number. Only its text placeholder holds notes.
  return placedShapes(childAt({ element: notes?.root, path: ['cSld', 'spTree'] }))
    .filter(({ shape }) => placeholderOf(shape) === 'text').flatMap(({ shape }) => paragraphs(shape));
}

async function readSlide({ slide, ...scope }: Scope & { slide: PptxPart }): Promise<PptxSlideContent> {
  const { size, load } = scope;
  const layout = await linkedPart({ part: slide, type: 'slideLayout', load });
  const master = await linkedPart({ part: layout, type: 'slideMaster', load });
  const palette = master ? paletteOf({ theme: await linkedPart({ part: master, type: 'theme', load }), master }) : new Map<string, string>();
  const { name } = layoutName(layout);
  return { ...(name && { layout: name }), hidden: slide.root.attributes.show === '0', ...readSurface({ part: slide, size, palette }), notes: await readNotes({ slide, ...scope }) };
}

function slideSize(presentation: PptxPart): { width: number; height: number } {
  const { cx, cy } = childAt({ element: presentation.root, path: ['sldSz'] })?.attributes ?? {};
  // Positions are divided by the size, so an invalid one falls back to PowerPoint's widescreen default.
  return Number(cx) > 0 && Number(cy) > 0 ? { width: Number(cx), height: Number(cy) } : { width: 12_192_000, height: 6_858_000 };
}

async function readImages({ zip, surfaces }: { zip: JSZip; surfaces: readonly PptxSurface[] }): Promise<PptxImage[]> {
  const paths = new Set(surfaces.flatMap(({ backgroundImage, shapes }) => [backgroundImage, ...shapes.map(({ image }) => image)]));
  const images: PptxImage[] = [];
  for (const path of paths) {
    const mime = rasterMimes[path?.split('.').at(-1)?.toLowerCase() ?? ''];
    const bytes = mime && await zip.file(path!)?.async('nodebuffer');
    if (bytes && matchesDocxRaster({ bytes, mime: mime! })) images.push({ path: path!, mime: mime!, bytes });
  }
  return images;
}

async function readPresentation(zip: JSZip, { signal }: FileOperationOptions): Promise<PptxPresentation> {
  const load = createPartLoader({ zip });
  const presentation = (await load({ path: 'ppt/presentation.xml' }))!;
  const size = slideSize(presentation);
  const themes: PptxTheme[] = [];
  const slides: PptxSlideContent[] = [];
  for (const master of await listedParts({ part: presentation, list: 'sldMasterIdLst', load })) {
    signal?.throwIfAborted();
    themes.push(await readTheme({ master, size, load }));
  }
  for (const slide of await listedParts({ part: presentation, list: 'sldIdLst', load })) {
    signal?.throwIfAborted();
    slides.push(await readSlide({ slide, size, load }));
  }
  const images = await readImages({ zip, surfaces: [...themes, ...themes.flatMap(theme => theme.layouts), ...slides] });
  return { size: { width: Math.round(size.width / emuPerPoint), height: Math.round(size.height / emuPerPoint) }, themes, slides, images };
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
