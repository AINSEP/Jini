/** The boxes of a rendered slide that can be moved and resized, and one change to one of them. */
import { boxStampAttribute } from '../typed-text.js';
import { dragBox, placeInStyle, type BoxRect } from './box-geometry.js';
import type { SlideBoxEdge } from './ports.js';
import type { SlideStep, SlideWriter, SourceRange } from './slide-writer.js';

export type SlideBox = { element: HTMLElement; range: SourceRange };
export type DrawnBox = { index: number; tag: string; name: string; bare: boolean; rect: BoxRect };
export type BoxChangeKind = 'move' | SlideBoxEdge;

const styleOf = (element: Element) => element.ownerDocument.defaultView!.getComputedStyle(element);

export function rectOf(element: Element): BoxRect {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
}

const distorts = ['transform', 'translate', 'rotate', 'scale'] as const;

/** Handles around a turned or scaled box would sit in the wrong places. */
function transformed(element: Element) {
  for (let at: Element | null = element; at && at.localName !== 'body'; at = at.parentElement) {
    const style = styleOf(at);
    if (distorts.some((name) => style[name] && style[name] !== 'none')) return true;
  }
  return false;
}

/** The marked start tag, when the mark still names this element's own in the source. */
function markedRange(element: Element, source: string): SourceRange | undefined {
  const [start, end] = element.getAttribute(boxStampAttribute)!.split(':').map(Number) as [number, number];
  const tag = source.slice(start, end);
  const opening = `<${element.localName}`.toLowerCase();
  const named = tag.slice(0, opening.length).toLowerCase() === opening && /^[\s/>]/u.test(tag.slice(opening.length));
  return named && tag.endsWith('>') ? { start, end } : undefined;
}

function movable(element: HTMLElement) {
  const { width, height } = rectOf(element);
  return styleOf(element).position === 'absolute' && width > 0 && height > 0 && !transformed(element);
}

export function findSlideBoxes(doc: Document, writer: SlideWriter): SlideBox[] {
  const content = writer.written();
  if (content.layout !== 'html') return [];
  return [...doc.querySelectorAll<HTMLElement>(`[${boxStampAttribute}]`)].filter(movable).flatMap((element) => {
    const range = markedRange(element, content.html);
    if (!range) return [];
    writer.ranges.push(range);
    return [{ element, range }];
  });
}

/** Its words or description; failing both, its tag and place, so that two bare boxes can be told apart. */
function nameOf(element: Element, index: number) {
  const words = (element.textContent ?? '').replace(/\s+/gu, ' ').trim();
  const name = words || element.getAttribute('alt') || element.getAttribute('aria-label') || `${element.localName} ${index + 1}`;
  return name.length > 40 ? `${name.slice(0, 39)}…` : name;
}

export const drawBox = ({ element }: SlideBox, index: number): DrawnBox => ({
  index, tag: element.localName, name: nameOf(element, index), bare: !element.textContent?.trim(), rect: rectOf(element),
});

/** The innermost box holding `target`, or -1. */
export function boxAt(boxes: readonly SlideBox[], target: EventTarget | null) {
  for (let at = target as Element | null; at; at = at.parentElement) {
    const found = boxes.findIndex(({ element }) => element === at);
    if (found >= 0) return found;
  }
  return -1;
}

const pixels = (value: string) => Number.parseFloat(value) || 0;

function geometryOf(element: HTMLElement) {
  const { left, top, width, height, marginLeft, marginTop, marginRight, marginBottom } = styleOf(element);
  return {
    left: pixels(left) + pixels(marginLeft), top: pixels(top) + pixels(marginTop), width: pixels(width), height: pixels(height),
    margin: [marginLeft, marginTop, marginRight, marginBottom].some(pixels),
  };
}

type Geometry = ReturnType<typeof geometryOf>;

const px = (value: number) => `${Math.round(value)}px`;

function declarationsFor(css: Geometry, from: BoxRect, to: BoxRect, sized: boolean) {
  return {
    left: px(css.left + to.x - from.x), top: px(css.top + to.y - from.y),
    ...(sized && { width: px(css.width + to.width - from.width), height: px(css.height + to.height - from.height) }),
    right: 'auto', bottom: 'auto', ...(css.margin && { margin: '0' }),
  };
}

const show = (element: HTMLElement, set: Record<string, string>) => {
  for (const [name, value] of Object.entries(set)) element.style.setProperty(name, value);
};

/** Reads an attribute value's character references the way a browser does. */
function decodeAttribute(doc: Document, value: string) {
  const read = doc.createElement('template');
  read.innerHTML = `<p title="${value.replaceAll('"', '&quot;')}"></p>`;
  return read.content.firstElementChild!.getAttribute('title')!;
}

/** One drag or nudge of a box: shown on the frame as it goes, and written to the slide's source once. */
export function startBoxChange(writer: SlideWriter, { element, range }: SlideBox) {
  const held = element.getAttribute('style');
  const from = rectOf(element);
  const css = geometryOf(element);
  let set: Record<string, string> | undefined;

  const restore = () => held === null ? element.removeAttribute('style') : element.setAttribute('style', held);

  function apply(kind: BoxChangeKind, dx: number, dy: number) {
    const to = dragBox(from, kind, Math.round(dx), Math.round(dy));
    restore();
    set = undefined;
    if (to.x === from.x && to.y === from.y && to.width === from.width && to.height === from.height) return;
    set = declarationsFor(css, from, to, kind !== 'move');
    show(element, set);
    const now = rectOf(element);
    // A box stretched between two sides loses its size once those are released, so a move writes it then.
    if (kind === 'move' && (now.width !== from.width || now.height !== from.height)) {
      set = declarationsFor(css, from, to, true);
      show(element, set);
    }
  }

  function commit(step: SlideStep) {
    const content = writer.written();
    if (!set || content.layout !== 'html') return;
    const tag = placeInStyle(content.html.slice(range.start, range.end), set, (value) => decodeAttribute(element.ownerDocument, value));
    if (!writer.replace(range, tag, step)) restore();
  }

  return { apply, commit };
}
