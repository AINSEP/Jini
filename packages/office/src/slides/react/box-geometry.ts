/** Where a dragged box ends up, and how that is written into its start tag. */
import { slideSize } from '../../slides.js';
import type { SlideBoxEdge } from './ports.js';
import { startTagAttributes } from './start-tag-attributes.js';

/** In the slide's own pixels. */
export type BoxRect = { x: number; y: number; width: number; height: number };

const smallest = 16;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** How far a span may travel. One that already overhangs may stay where it is, but go no further. */
const travel = (start: number, size: number, limit: number, by: number) =>
  clamp(by, Math.min(0, -start), Math.max(0, limit - start - size));

/** One axis of a resize: `side` is -1 for the near edge, 1 for the far edge and 0 when neither is held. */
function stretch(start: number, size: number, limit: number, side: number, by: number): [number, number] {
  if (!side) return [start, size];
  const shrink = Math.max(0, size - smallest);
  if (side > 0) return [start, size + clamp(by, -shrink, Math.max(0, limit - start - size))];
  const moved = clamp(by, Math.min(0, -start), shrink);
  return [start + moved, size - moved];
}

function sideOf(edge: SlideBoxEdge, near: string, far: string) {
  if (edge.includes(far)) return 1;
  return edge.includes(near) ? -1 : 0;
}

const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** The step an arrow key asks for, in slide pixels: ten with Shift. Undefined for any other key. */
export function arrowStep({ key, shiftKey }: { key: string; shiftKey: boolean }): [number, number] | undefined {
  const arrow = arrows[key];
  const size = shiftKey ? 10 : 1;
  return arrow && [arrow[0] * size, arrow[1] * size];
}

/** Whether `rect` meets no other that is as small as it or smaller, and so may be laid over all of them. */
export function smallestWhereItIs(rect: BoxRect, others: readonly BoxRect[]) {
  const area = ({ width, height }: BoxRect) => width * height;
  const meets = (other: BoxRect) => other.x < rect.x + rect.width && rect.x < other.x + other.width
    && other.y < rect.y + rect.height && rect.y < other.y + other.height;
  return others.every((other) => !meets(other) || area(other) > area(rect));
}

export function dragBox({ x, y, width, height }: BoxRect, kind: 'move' | SlideBoxEdge, dx: number, dy: number): BoxRect {
  if (kind === 'move') return { x: x + travel(x, width, slideSize.width, dx), y: y + travel(y, height, slideSize.height, dy), width, height };
  const [left, wide] = stretch(x, width, slideSize.width, sideOf(kind, 'w', 'e'), dx);
  const [top, tall] = stretch(y, height, slideSize.height, sideOf(kind, 'n', 's'), dy);
  return { x: left, y: top, width: wide, height: tall };
}

type Nesting = { quote: string; depth: number };

/** Whether `char` leaves the text inside quotes or brackets, and how deep. */
function nest({ quote, depth }: Nesting, char: string): Nesting {
  if (quote) return { quote: char === quote ? '' : quote, depth };
  if (char === '"' || char === "'") return { quote: char, depth };
  if (char === '(') return { quote, depth: depth + 1 };
  return { quote, depth: char === ')' ? depth - 1 : depth };
}

/** A style's declarations, split only where a semicolon is not inside quotes or brackets. */
function declarations(style: string) {
  const found: string[] = [];
  let from = 0;
  let open: Nesting = { quote: '', depth: 0 };
  for (let at = 0; at < style.length; at += 1) {
    open = nest(open, style[at]!);
    if (style[at] === ';' && !open.quote && open.depth <= 0) {
      found.push(style.slice(from, at));
      from = at + 1;
    }
  }
  found.push(style.slice(from));
  return found.map((item) => item.trim()).filter(Boolean);
}

function restyle(style: string, set: Record<string, string>) {
  const kept = declarations(style).filter((item) => !(item.split(':')[0]!.trim().toLowerCase() in set));
  return [...kept, ...Object.entries(set).map(([name, value]) => `${name}: ${value}`)].join('; ');
}

const quoted = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/** The start tag with these style declarations set. Everything else in the tag stays as the author wrote it. */
export function placeInStyle(tag: string, set: Record<string, string>, decode: (value: string) => string = (value) => value) {
  const name = tag.search(/[\s/>]/u);
  const rest = tag.slice(name);
  const style = startTagAttributes(rest).find((attribute) => attribute.name.toLowerCase() === 'style');
  const written = `style="${quoted(restyle(decode(style?.value ?? ''), set))}"`;
  // The whitespace before the old name stays as it was.
  if (style) return tag.slice(0, name) + rest.slice(0, style.nameStart) + written + rest.slice(style.end);
  // Before the closing `>` or `/>`, and before any space leading up to it.
  const close = tag.slice(0, tag.endsWith('/>') ? -2 : -1).trimEnd().length;
  return `${tag.slice(0, close)} ${written}${tag.slice(close)}`;
}
