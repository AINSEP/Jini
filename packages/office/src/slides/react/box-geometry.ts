/** Where a dragged box ends up, and how that is written into its start tag. */
import { slideSize } from '../../slides.js';
import type { SlideBoxEdge } from './ports.js';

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

const sideOf = (edge: SlideBoxEdge, near: string, far: string) => edge.includes(far) ? 1 : edge.includes(near) ? -1 : 0;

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

/** One attribute of a start tag: its name, and its value in whichever quoting it was written. */
const attribute = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;

const quoted = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/** The start tag with these style declarations set. Everything else in the tag stays as the author wrote it. */
export function placeInStyle(tag: string, set: Record<string, string>, decode: (value: string) => string = (value) => value) {
  const name = tag.search(/[\s/>]/u);
  const rest = tag.slice(name);
  const style = [...rest.matchAll(attribute)].find((match) => match[1]!.toLowerCase() === 'style');
  const written = `style="${quoted(restyle(decode(style?.[2] ?? style?.[3] ?? style?.[4] ?? ''), set))}"`;
  if (style) {
    const gap = style[0].slice(0, style[0].length - style[0].trimStart().length);
    return tag.slice(0, name) + rest.slice(0, style.index) + gap + written + rest.slice(style.index + style[0].length);
  }
  const close = /\s*\/?>$/u.exec(tag)!.index;
  return `${tag.slice(0, close)} ${written}${tag.slice(close)}`;
}
