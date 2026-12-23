import { childAt, descendants, isTrue, oneLine, relationId, type XmlElement } from './office-xml.js';
import type { PptxPart } from './pptx-package.js';

/** Percent of the slide, measured from its top left corner. */
export interface PptxBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface PptxTextStyle { readonly points?: number; readonly bold?: boolean; readonly color?: string; readonly font?: string }
export type PptxTextAlign = 'left' | 'center' | 'right' | 'justify';

/** Text, names and links come from the file. Treat them as untrusted. */
export interface PptxShape {
  readonly kind: 'shape' | 'picture' | 'table' | 'chart' | 'graphic';
  /** What a layout reserves this place for, such as `title`, `subtitle`, `text`, `content` or `picture`. An unknown type is `other`. */
  readonly placeholder?: string;
  /** Absent when a slide leaves the position to its layout. */
  readonly box?: PptxBox;
  /** Hex color, a gradient written as `#A to #B`, or `picture`. */
  readonly fill?: string;
  readonly style?: PptxTextStyle;
  /** One entry for each paragraph or table row. */
  readonly text: readonly string[];
  /** Alignment each entry of `text` sets on itself; null when left to the layout or master. Absent when none sets it, and on tables. */
  readonly align?: readonly (PptxTextAlign | null)[];
  /** Path of an entry in the presentation's images. */
  readonly image?: string;
}

export interface PptxSurface { readonly background?: string; readonly backgroundImage?: string; readonly shapes: readonly PptxShape[] }

type Size = { readonly width: number; readonly height: number };
type Box = PptxBox;
/** Resolves a theme color name, such as `accent1`, to its value. */
export type Palette = ReadonlyMap<string, string>;

// Maps, because these are looked up by names from the file and an object would also answer to `constructor`.
const shapeKinds: ReadonlyMap<string, PptxShape['kind']> = new Map([['sp', 'shape'], ['pic', 'picture'], ['graphicFrame', 'graphic'], ['cxnSp', 'graphic']]);
const placeholderNames: ReadonlyMap<string, string> = new Map(Object.entries({
  title: 'title', ctrTitle: 'title', subTitle: 'subtitle', obj: 'content', body: 'text', pic: 'picture', clipArt: 'picture', tbl: 'table', chart: 'chart',
  dgm: 'diagram', media: 'media', dt: 'date', hdr: 'header', ftr: 'footer', sldNum: 'slide number', sldImg: 'slide picture',
}));
const textAligns: ReadonlyMap<string, PptxTextAlign> = new Map([['l', 'left'], ['ctr', 'center'], ['r', 'right'], ['just', 'justify']]);
/** Dark and light 1 and 2, six accents and two link colors. */
const themeSlots = 12;
/** Theme slots a master maps by default. A master can choose others in its color map. */
const defaultColorMap: Readonly<Record<string, string>> = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };

export function themeColors(theme: PptxPart | undefined): [string, string][] {
  const scheme = childAt({ element: theme?.root, path: ['themeElements', 'clrScheme'] });
  return (scheme?.children.slice(0, themeSlots) ?? []).flatMap(({ name, children }) => {
    const value = children[0]?.attributes.lastClr ?? children[0]?.attributes.val;
    return value && /^[\da-f]{6}$/i.test(value) ? [[name, `#${value.toUpperCase()}`] as [string, string]] : [];
  });
}

export function paletteOf({ theme, master }: { theme: PptxPart | undefined; master: PptxPart }): Palette {
  const slots = new Map(themeColors(theme));
  const colors = new Map(slots);
  const map = { ...defaultColorMap, ...childAt({ element: master.root, path: ['clrMap'] })?.attributes };
  for (const [name, slot] of Object.entries(map)) {
    // Read the theme's own color, because a master may swap two slots.
    const color = slots.get(slot);
    if (color) colors.set(name, color);
  }
  return colors;
}

/** Say that a color is lighter or darker than the named one. The exact shade would need PowerPoint's own color math. */
function shadeOf(color: XmlElement): string {
  const names = new Set(color.children.map(child => child.name));
  if (names.has('lumOff') || names.has('tint')) return ' (lighter)';
  return names.has('lumMod') || names.has('shade') ? ' (darker)' : '';
}

function fillOf({ element, palette }: { element: XmlElement | undefined; palette: Palette }): string | undefined {
  if (childAt({ element, path: ['blipFill'] })) return 'picture';
  const gradient = childAt({ element, path: ['gradFill', 'gsLst'] })?.children ?? [];
  const colors = [childAt({ element, path: ['solidFill'] }), ...gradient].flatMap(holder => {
    const color = holder?.children[0];
    const value = color?.attributes.val;
    if (!color || !value) return [];
    const known = color.name === 'schemeClr' ? palette.get(value) : /^[\da-f]{6}$/i.test(value) && `#${value.toUpperCase()}`;
    return known ? [known + shadeOf(color)] : [];
  });
  return colors.length ? colors.join(' to ') : undefined;
}

function backgroundOf({ part, palette }: { part: PptxPart; palette: Palette }): string | undefined {
  const background = childAt({ element: part.root, path: ['cSld', 'bg'] });
  const reference = childAt({ element: background, path: ['bgRef'] });
  // A reference holds its color directly, like a solid fill.
  if (reference) return fillOf({ palette, element: { ...reference, children: [{ ...reference, name: 'solidFill' }] } });
  return fillOf({ element: childAt({ element: background, path: ['bgPr'] }), palette });
}

/** One entry per paragraph. Empty paragraphs only add space on a slide. */
function readParagraphs(element: XmlElement): { text: string; align: PptxTextAlign | null }[] {
  return descendants({ element, name: 'p' }).map(paragraph => ({
    text: oneLine(paragraph.children.map(run => run.name === 'br' ? ' ' : childAt({ element: run, path: ['t'] })?.text ?? '').join('')),
    align: textAligns.get(childAt({ element: paragraph, path: ['pPr'] })?.attributes.algn ?? '') ?? null,
  })).filter(({ text }) => text);
}

export function paragraphs(element: XmlElement): string[] {
  return readParagraphs(element).map(({ text }) => text);
}

function numbers({ element, names }: { element: XmlElement | undefined; names: readonly [string, string] }): [number, number] | undefined {
  const [first, second] = names.map(name => Number(element?.attributes[name] ?? NaN));
  return Number.isFinite(first) && Number.isFinite(second) ? [first!, second!] : undefined;
}

function boxOf({ transform, prefix = '' }: { transform: XmlElement | undefined; prefix?: 'ch' | '' }): Box | undefined {
  const [offset, extent] = prefix ? ['chOff', 'chExt'] : ['off', 'ext'];
  const position = numbers({ element: childAt({ element: transform, path: [offset!] }), names: ['x', 'y'] });
  const size = numbers({ element: childAt({ element: transform, path: [extent!] }), names: ['cx', 'cy'] });
  return position && size && { x: position[0], y: position[1], width: size[0], height: size[1] };
}

type Placed = { readonly shape: XmlElement; readonly box: Box | undefined };

/** Shapes inside a group use the group's own coordinates. Convert them to slide coordinates. */
function ungroup(group: XmlElement): Placed[] {
  const transform = childAt({ element: group, path: ['grpSpPr', 'xfrm'] });
  const outer = boxOf({ transform });
  const inner = boxOf({ transform, prefix: 'ch' });
  const shapes = placedShapes(group);
  if (!outer || !inner || !inner.width || !inner.height) return shapes;
  const scaleX = outer.width / inner.width;
  const scaleY = outer.height / inner.height;
  return shapes.map(({ shape, box }) => ({ shape, box: box && {
    x: outer.x + (box.x - inner.x) * scaleX, y: outer.y + (box.y - inner.y) * scaleY, width: box.width * scaleX, height: box.height * scaleY,
  } }));
}

export function placedShapes(tree: XmlElement | undefined): Placed[] {
  return (tree?.children ?? []).flatMap((shape): Placed[] => {
    if (shape.name === 'grpSp') return ungroup(shape);
    // The other branches repeat the same content for older versions of PowerPoint.
    if (shape.name === 'AlternateContent') return placedShapes(shape.children[0]);
    if (!shapeKinds.has(shape.name)) return [];
    const transform = childAt({ element: shape, path: ['spPr', 'xfrm'] }) ?? childAt({ element: shape, path: ['xfrm'] });
    return [{ shape, box: boxOf({ transform }) }];
  });
}

export function placeholderOf(shape: XmlElement): string | undefined {
  const holder = shape.children.find(child => /^nv.*Pr$/.test(child.name));
  const placeholder = childAt({ element: holder, path: ['nvPr', 'ph'] });
  if (!placeholder) return undefined;
  return placeholderNames.get(placeholder.attributes.type ?? 'obj') ?? 'other';
}

function kindOf(shape: XmlElement): PptxShape['kind'] {
  if (shape.name !== 'graphicFrame') return shapeKinds.get(shape.name)!;
  const data = childAt({ element: shape, path: ['graphic', 'graphicData'] })?.children[0]?.name;
  return data === 'tbl' ? 'table' : data === 'chart' ? 'chart' : 'graphic';
}

function percentBox({ box, size }: { box: Box; size: Size }): Box {
  const percent = (value: number, whole: number) => Math.round(value / whole * 1000) / 10;
  return { x: percent(box.x, size.width), y: percent(box.y, size.height), width: percent(box.width, size.width), height: percent(box.height, size.height) };
}

function shapeText(shape: XmlElement): string[] {
  const rows = descendants({ element: shape, name: 'tr' });
  if (rows.length) return rows.map(row => row.children.filter(cell => cell.name === 'tc').map(cell => paragraphs(cell).join(' ')).join(' | '));
  return paragraphs(shape);
}

function textAlign(shape: XmlElement): Pick<PptxShape, 'align'> {
  // A table entry is a whole row, whose cells can each be aligned differently.
  if (descendants({ element: shape, name: 'tr' }).length) return {};
  const align = readParagraphs(shape).map(paragraph => paragraph.align);
  return align.some(Boolean) ? { align } : {};
}

export function textStyle({ style, palette }: { style: XmlElement | undefined; palette: Palette }): PptxTextStyle | undefined {
  const points = Number(style?.attributes.sz) / 100;
  const color = fillOf({ element: style, palette });
  const font = childAt({ element: style, path: ['latin'] })?.attributes.typeface;
  const bold = style?.attributes.b;
  const found = { ...(points && { points }), ...(bold !== undefined && { bold: isTrue(bold) }), ...(color && { color }),
    ...(font && !font.startsWith('+') && { font }) };
  return Object.keys(found).length ? found : undefined;
}

/** The part holding the picture a shape or background shows. A linked web picture has none. */
function imageOf({ element, part }: { element: XmlElement | undefined; part: PptxPart }): string | undefined {
  const blip = childAt({ element, path: ['blipFill', 'blip'] });
  const id = blip && relationId(blip);
  return id ? part.links.get(id) : undefined;
}

type Scene = { readonly part: PptxPart; readonly size: Size; readonly palette: Palette };

function shapeStyles(style: PptxTextStyle | undefined, fill: string | undefined, image: string | undefined) {
  const pictureFill = fill ?? (image && 'picture');
  return { ...(pictureFill && { fill: pictureFill }), ...(style && { style }), ...(image && { image }) };
}

function readShape({ shape, box }: Placed, { part, size, palette }: Scene): PptxShape {
  const placeholder = placeholderOf(shape);
  const properties = childAt({ element: shape, path: ['spPr'] });
  const fill = shape.name === 'sp' ? fillOf({ element: properties, palette }) : undefined;
  // A layout sets the style of its placeholder. A plain text box sets it on the text itself.
  const style = textStyle({ palette, style: childAt({ element: shape, path: ['txBody', 'lstStyle', 'lvl1pPr', 'defRPr'] })
    ?? descendants({ element: shape, name: 'rPr' })[0] });
  const image = imageOf({ element: shape.name === 'pic' ? shape : properties, part });
  return { kind: kindOf(shape), text: shapeText(shape), ...textAlign(shape), ...(placeholder && { placeholder }), ...(box && { box: percentBox({ box, size }) }),
    ...shapeStyles(style, fill, image) };
}

/** Read what a slide, layout or master draws, from back to front. */
export function readSurface(scene: Scene): PptxSurface {
  const { part, palette } = scene;
  const background = backgroundOf({ part, palette });
  const backgroundImage = imageOf({ element: childAt({ element: part.root, path: ['cSld', 'bg', 'bgPr'] }), part });
  return { ...(background && { background }), ...(backgroundImage && { backgroundImage }),
    shapes: placedShapes(childAt({ element: part.root, path: ['cSld', 'spTree'] })).map(placed => readShape(placed, scene)) };
}
