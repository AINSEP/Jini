/**
 * Lifts the text of a rendered slide out of its picture, for editable PowerPoint export.
 *
 * The functions below run inside the slide page: each is turned into source text, so none may use an
 * import or a module constant. Anything PowerPoint cannot reproduce stays in the picture, and so does
 * the whole of its block, so half a sentence is never native text.
 */
import { z } from 'zod';

const run = z.object({
  text: z.string(), font: z.string(), size: z.number().positive(), bold: z.boolean(), italic: z.boolean(),
  underline: z.boolean(), color: z.string().regex(/^[0-9A-F]{6}$/u), alpha: z.number().min(0).max(1), spacing: z.number(),
});
const box = z.object({
  x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive(),
  align: z.enum(['left', 'center', 'right', 'justify']), lineHeight: z.number().positive().optional(),
  /** False when the browser broke no line by itself, so PowerPoint must not either. */
  wrap: z.boolean().optional(),
  runs: z.array(run).min(1),
});
const slideText = z.object({ boxes: z.array(box), pictureText: z.boolean() });

export type SlideTextRun = z.infer<typeof run>;
export type SlideTextBox = z.infer<typeof box>;
/** `pictureText` is true when the slide also has text that stayed in the picture. */
export type SlideText = z.infer<typeof slideText>;

export const readSlideText = (value: unknown): SlideText => slideText.parse(value);

type Block = { block: Element; items: Node[] };
type Union = { left: number; top: number; right: number; bottom: number };

function isInline(display: string) {
  return display === 'inline' || display === 'contents';
}

function ownBlock(element: Element, block: Element, display: string) {
  return !isInline(display) && element.localName !== 'br' ? element : block;
}

/** Text nodes and line breaks, grouped under the nearest element that lays out its own lines. */
function textBlocks(root: Element): Block[] {
  const blocks = new Map<Element, Node[]>();
  const visit = (element: Element, block: Element) => {
    const display = getComputedStyle(element).display;
    if (display === 'none' || /^(style|script|template|canvas)$/iu.test(element.localName)) return;
    const own = ownBlock(element, block, display);
    for (const node of Array.from(element.childNodes)) {
      const child = node as Element;
      if (node.nodeType === 1 && child.localName !== 'br') visit(child, own);
      else if ([1, 3].includes(node.nodeType)) blocks.set(own, [...blocks.get(own) ?? [], node]);
    }
  };
  visit(root, root);
  return Array.from(blocks, ([block, items]) => ({ block, items }));
}

function words(items: Node[]) {
  return items.filter((node) => node.nodeType === 3 && /\S/u.test(node.textContent ?? ''));
}

function hasEffect(element: Element) {
  const style = getComputedStyle(element) as unknown as Record<string, string | undefined>;
  // Moving text is harmless: the measured position already includes it. Tailwind centres boxes this way.
  const turned = Boolean(style.transform) && !/^(none|matrix\(1, 0, 0, 1, .*\))$/u.test(style.transform!);
  const plain = { rotate: 'none', scale: 'none', filter: 'none', clipPath: 'none',
    maskImage: 'none', textShadow: 'none', writingMode: 'horizontal-tb', mixBlendMode: 'normal', fontVariantCaps: 'normal',
    direction: 'ltr' };
  return /^(svg|math|select|textarea)$/iu.test(element.localName) || turned || Number(style.opacity || 1) < 1 ||
    Object.entries(plain).some(([name, value]) => Boolean(style[name]) && style[name] !== value);
}

/** Superscripts and other text moved off its line. CSS resets often do this with an offset, not `vertical-align`. */
function isShifted(element: Element, block: Element): boolean {
  if (element === block || !element.parentElement) return false;
  const style = getComputedStyle(element);
  const moved = style.position === 'relative' && [style.top, style.left].some((value) => Boolean(parseFloat(value)));
  return moved || !/^(baseline|)$/u.test(style.verticalAlign ?? '') || isShifted(element.parentElement, block);
}

/** Gradient, outlined and recoloured text have no faithful PowerPoint run. */
function hasTextEffect(element: Element) {
  const style = getComputedStyle(element) as unknown as Record<string, string | undefined>;
  return `${style.backgroundClip} ${style.webkitBackgroundClip}`.includes('text') ||
    Boolean(style.webkitTextFillColor) && style.webkitTextFillColor !== style.color ||
    parseFloat(style.webkitTextStrokeWidth || '0') > 0;
}

function ancestors(element: Element, root: Element) {
  const chain = [element];
  for (let next = element; next !== root && next.parentElement; next = next.parentElement) chain.push(next.parentElement);
  return chain;
}

/** A coloured, thick, offset or wavy underline. PowerPoint would draw a plain one instead. */
function isCustomLine(element: Element) {
  const style = getComputedStyle(element);
  const plain = { textDecorationColor: style.color, textDecorationStyle: 'solid', textDecorationThickness: 'auto', textUnderlineOffset: 'auto' };
  return Object.entries(plain).some(([name, value]) => {
    const actual = (style as unknown as Record<string, string | undefined>)[name];
    return Boolean(actual) && actual !== value;
  });
}

/** Returns the elements in this block that draw its underline, or undefined when it must stay a picture. */
function underlines(element: Element, block: Element, root: Element): Element[] | undefined {
  const found: Element[] = [];
  for (const next of ancestors(element, root)) {
    const line = getComputedStyle(next).textDecorationLine ?? '';
    if (/line-through|overline/u.test(line)) return undefined;
    if (!line.includes('underline')) continue;
    // A decoration declared outside the block may also run under text that is not extracted.
    if (!block.contains(next) || isCustomLine(next)) return undefined;
    found.push(next);
  }
  return found;
}

function hasPseudoText(element: Element) {
  return ['::before', '::after'].some((pseudo) => {
    const style = getComputedStyle(element, pseudo);
    const content = style.content || 'none';
    return content !== 'none' && content !== 'normal' && !/^(absolute|fixed)$/u.test(style.position);
  });
}

/** Inline text with its own background, border or wide gap. Those cannot follow words that PowerPoint may set wider. */
function isInlineBox(element: Element) {
  const style = getComputedStyle(element) as unknown as Record<string, string | undefined>;
  const size = (name: string) => Math.abs(parseFloat(style[name] || '0'));
  return !/^(rgba\(0, 0, 0, 0\)|transparent|)$/u.test(style.backgroundColor ?? '') ||
    !/^(none|)$/u.test(style.backgroundImage ?? '') ||
    ['Top', 'Right', 'Bottom', 'Left'].some((side) => size(`border${side}Width`) > 0) ||
    ['marginLeft', 'marginRight', 'paddingLeft', 'paddingRight'].some((name) => size(name) > 4);
}

/** True when something besides this block's own text takes up room among its lines. */
function isMixed(element: Element): boolean {
  if (hasPseudoText(element)) return true;
  return Array.from(element.children).some((child) => {
    const style = getComputedStyle(child);
    if (style.display === 'none' || /^(absolute|fixed)$/u.test(style.position)) return false;
    if (child.localName === 'br') return false;
    if (/^(img|svg|canvas|video|input|select|textarea|iframe|math)$/iu.test(child.localName)) return true;
    return !isInline(style.display) || Boolean(style.cssFloat) && style.cssFloat !== 'none' || isInlineBox(child) || isMixed(child);
  });
}

function textRects(node: Node): DOMRect[] {
  const range = document.createRange();
  range.selectNodeContents(node);
  return Array.from(range.getClientRects()).filter((rect) => rect.width > 0.5 && rect.height > 0.5);
}

/** Glyph boxes may overhang a tight line box, so the vertical allowance follows the text height. */
function isClipped(rects: DOMRect[], element: Element, root: Element) {
  return ancestors(element, root).some((next) => {
    const style = getComputedStyle(next);
    if (next !== root && [style.overflowX, style.overflowY].every((value) => !value || value === 'visible')) return false;
    const frame = next.getBoundingClientRect();
    return rects.some((rect) => rect.left < frame.left - 1 || rect.right > frame.right + 1 ||
      rect.top < frame.top - rect.height / 4 || rect.bottom > frame.bottom + rect.height / 4);
  });
}

function isCovered(rects: DOMRect[], block: Element) {
  return rects.some((rect) => [rect.left + 1, rect.left + rect.width / 2, rect.right - 1].some((x) => {
    const hit = document.elementFromPoint(x, rect.top + rect.height / 2);
    return !hit || !block.contains(hit) && !hit.contains(block);
  }));
}

/** Groups the rectangles of a block into its visual lines. */
function linesOf(rects: DOMRect[]) {
  // Compared near the baseline: tight lines overlap, and small text beside large text starts lower on the same line.
  const baseline = (rect: DOMRect) => rect.bottom - rect.height / 5;
  const lines: DOMRect[][] = [];
  for (const [index, rect] of rects.entries()) {
    const before = rects[index - 1];
    if (!before || rect.left < before.left ||
      Math.abs(baseline(rect) - baseline(before)) > Math.min(rect.height, before.height) / 2) lines.push([rect]);
    else lines.at(-1)!.push(rect);
  }
  return lines;
}

/** Left-aligned lines must share one left edge. Floats, columns, indents and inside markers break that. */
function startsEvenly(lines: DOMRect[][], block: Element) {
  return /^(center|right|end)$/u.test(getComputedStyle(block).textAlign) ||
    lines.every((line) => Math.abs(line[0]!.left - lines[0]![0]!.left) <= 2);
}

function tallest(line: DOMRect[]) {
  return line.reduce((best, rect) => rect.height > best.height ? rect : best);
}

/** The largest line height among the words. A block's own value can be far smaller than its large text needs. */
function pitchOf(nodes: Node[]) {
  return Math.max(...nodes.map((node) =>
    parseFloat(getComputedStyle(node.parentNode as Element).lineHeight) || Math.max(...textRects(node).map((rect) => rect.height))));
}

/** PowerPoint gives every line of a paragraph the same height, so all lines must sit on that grid. */
function isEvenlySpaced(lines: DOMRect[][], pitch: number) {
  const middle = (line: DOMRect[]) => tallest(line).top + tallest(line).height / 2;
  return lines.every((line, index) => {
    if (!index) return true;
    const steps = (middle(line) - middle(lines[0]!)) / pitch;
    return steps > 0.5 && Math.abs(steps - Math.round(steps)) * pitch <= Math.max(3, pitch / 10);
  });
}

function toColor(value: string) {
  let parts = /^rgba?\(([^)]+)\)/u.exec(value)?.[1]?.split(/[\s,/]+/u).filter(Boolean).map(Number);
  if (!parts) {
    // Other colour spaces (oklch, color()) are converted by painting one pixel.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 255] = context.getImageData(0, 0, 1, 1).data;
    parts = [r, g, b, a / 255];
  }
  const color = parts.slice(0, 3).map((part) => Math.round(part).toString(16).padStart(2, '0')).join('').toUpperCase();
  return { color, alpha: parts[3] ?? 1 };
}

function transformed(text: string, transform: string) {
  if (transform === 'uppercase') return text.toUpperCase();
  if (transform === 'lowercase') return text.toLowerCase();
  return transform === 'capitalize' ? text.replace(/(^|\s)(\p{L})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase()) : text;
}

function toPiece(node: Node, underline: boolean) {
  const element = node.parentNode as Element;
  const style = getComputedStyle(element);
  const space = style.whiteSpace ?? '';
  const mode = /^(pre|pre-wrap|break-spaces)$/u.test(space) ? 'keep' : space === 'pre-line' ? 'lines' : 'collapse';
  const format = {
    font: style.fontFamily, size: parseFloat(style.fontSize), bold: Number(style.fontWeight) >= 600,
    italic: Boolean(style.fontStyle) && style.fontStyle !== 'normal', underline, ...toColor(style.color),
    spacing: parseFloat(style.letterSpacing) || 0,
  };
  const broken = node.nodeType === 1;
  return { mode: broken ? 'keep' : mode, format, text: broken ? '\n' : transformed(node.textContent ?? '', style.textTransform) };
}

function collapsed(raw: string, mode: string, last: string) {
  if (mode === 'keep') return raw;
  const text = mode === 'lines' ? raw.replace(/[ \t\r\f]+/gu, ' ').replace(/ ?\n ?/gu, '\n') : raw.replace(/[ \t\n\r\f]+/gu, ' ');
  return last === ' ' || last === '\n' ? text.replace(/^ /u, '') : text;
}

function sameStyle(left: object, right: object) {
  return JSON.stringify({ ...left, text: '' }) === JSON.stringify({ ...right, text: '' });
}

type Run = ReturnType<typeof toPiece>['format'] & { text: string };

/** Trailing white space is not painted, so runs that hold nothing else go too. */
function trimEnd(runs: Run[]) {
  while (runs.length && !(runs.at(-1)!.text = runs.at(-1)!.text.replace(/[ \n]+$/u, ''))) runs.pop();
  return runs;
}

/** Collapses white space across runs as the browser does, then joins runs that look the same. */
function toRuns(pieces: Array<ReturnType<typeof toPiece>>) {
  const runs: Run[] = [];
  let last = ' ';
  for (const { mode, format, text: raw } of pieces) {
    const text = collapsed(raw, mode, last);
    const previous = runs.at(-1);
    if (previous && text.startsWith('\n')) previous.text = previous.text.replace(/ $/u, '');
    if (!text) continue;
    last = text.slice(-1);
    if (previous && sameStyle(previous, format)) previous.text += text;
    else runs.push({ ...format, text });
  }
  return trimEnd(runs);
}

function span(left: number, right: number, union: Union, align: string) {
  if (align === 'right') return { x: Math.min(left, union.left), w: union.right - Math.min(left, union.left) };
  if (align !== 'center') return { x: union.left, w: Math.max(right, union.right) - union.left };
  const middle = (union.left + union.right) / 2;
  const half = Math.max(Math.min(middle - left, right - middle), (union.right - union.left) / 2);
  return { x: middle - half, w: half * 2 };
}

function geometry(block: Element, lines: DOMRect[][], lineHeight: number, origin: DOMRect) {
  const rects = lines.flat();
  const style = getComputedStyle(block);
  const frame = block.getBoundingClientRect();
  const edge = (...values: string[]) => values.reduce((sum, value) => sum + (parseFloat(value) || 0), 0);
  const union = {
    left: Math.min(...rects.map((rect) => rect.left)), top: Math.min(...rects.map((rect) => rect.top)),
    right: Math.max(...rects.map((rect) => rect.right)), bottom: Math.max(...rects.map((rect) => rect.bottom)),
  };
  const align = ({ center: 'center', right: 'right', end: 'right', justify: 'justify' } as Record<string, string>)[style.textAlign] ?? 'left';
  const { x, w } = span(frame.left + edge(style.borderLeftWidth, style.paddingLeft),
    frame.right - edge(style.borderRightWidth, style.paddingRight), union, align);
  const leading = (lineHeight - tallest(lines[0]!).height) / 2;
  return { x: x - origin.left, y: union.top - leading - origin.top, w, h: union.bottom - union.top + leading * 2, align, lineHeight };
}

/** The lines and underline sources of one text node, or undefined when it must stay a picture. */
function readable(node: Node, block: Element, root: Element) {
  const element = node.parentNode as Element;
  const lines = underlines(element, block, root);
  if (!lines || getComputedStyle(element).visibility === 'hidden') return undefined;
  if (ancestors(element, root).some(hasEffect) || hasTextEffect(element) || isShifted(element, block)) return undefined;
  // Colour emoji ignore the text fill colour, so hiding them would not work.
  if (/\p{Emoji_Presentation}|\uFE0F/u.test(node.textContent ?? '')) return undefined;
  const rects = textRects(node);
  return isClipped(rects, element, root) ? undefined : { lines, rects };
}

function measure({ block, items }: Block, root: Element) {
  const nodes = words(items);
  const read = nodes.map((node) => readable(node, block, root));
  if (read.includes(undefined) || isMixed(block)) return undefined;
  const rects = read.flatMap((entry) => entry!.rects);
  if (!rects.length || isCovered(rects, block)) return undefined;
  const lines = linesOf(rects);
  const pitch = pitchOf(nodes);
  if (!startsEvenly(lines, block) || !isEvenlySpaced(lines, pitch)) return undefined;
  const underlined = (node: Node) => node.nodeType === 3 && Boolean(underlines(node.parentNode as Element, block, root)?.length);
  const runs = toRuns(items.map((node) => toPiece(node, underlined(node))));
  if (!runs.length) return undefined;
  const decorated = read.flatMap((entry) => entry!.lines);
  const written = runs.map((next) => next.text).join('').split('\n').filter((line) => line.trim()).length;
  return { box: { ...geometry(block, lines, pitch, root.getBoundingClientRect()), wrap: lines.length > written, runs }, nodes, decorated };
}

/** A wrapper of its own hides the words without touching list markers or generated content. */
function hideText(nodes: Node[], decorated: Element[]) {
  for (const node of nodes) {
    const wrapper = document.createElement('jini-hide');
    wrapper.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
    node.parentNode!.insertBefore(wrapper, node);
    wrapper.appendChild(node);
  }
  for (const element of decorated) {
    const { style } = element as HTMLElement;
    // A transition would still be fading the line out when the picture is taken.
    style.setProperty('transition', 'none', 'important');
    style.setProperty('text-decoration-color', 'transparent', 'important');
  }
}

async function separateSlideText() {
  const root = document.querySelector('.jini-office-slide') ?? document.body;
  // Hit testing must also see overlays that ignore the pointer.
  const hitAll = document.createElement('style');
  hitAll.textContent = '*{pointer-events:auto!important}';
  document.head.appendChild(hitAll);
  const blocks = textBlocks(root).filter(({ items }) => words(items).length);
  const inSentence = ({ block }: Block) => getComputedStyle(block).display.startsWith('inline') &&
    blocks.some((other) => other.block !== block && other.block.contains(block));
  const measured = blocks.map((entry) => inSentence(entry) ? undefined : measure(entry, root));
  hitAll.remove();
  const found = measured.flatMap((entry) => entry ? [entry] : []);
  for (const { nodes, decorated } of found) hideText(nodes, decorated);
  // Let the change reach the screen before the caller takes the picture.
  await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); setTimeout(done, 500); });
  return { boxes: found.map((entry) => entry.box), pictureText: measured.includes(undefined) };
}

const helpers = [isInline, ownBlock, textBlocks, words, hasEffect, isShifted, hasTextEffect, ancestors, isCustomLine, underlines, hasPseudoText,
  isInlineBox, isMixed, textRects, isClipped, isCovered, linesOf, startsEvenly, tallest, pitchOf, isEvenlySpaced, toColor, transformed, toPiece, collapsed, sameStyle, trimEnd, toRuns, span, geometry,
  readable, measure, hideText];

/** Evaluates to a promise of the slide's text. `__name` stands in for a helper some TS loaders inject. */
export const slideTextScript = `(() => { const __name = (target) => target;
${helpers.map(String).join('\n')}
return (${String(separateSlideText)})(); })()`;
