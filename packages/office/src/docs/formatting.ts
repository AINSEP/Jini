/** What Markdown cannot say: read it for the assistant, and carry it across a rewrite. */

export const textBlocks = 'p,h1,h2,h3,h4,h5,h6,pre,li,td,th';
const pictures = 'img,span[data-library-image]';
const headings = 'h1,h2,h3,h4,h5,h6';

type Styles = Partial<Record<'bold' | 'italic' | 'underline' | 'strike' | 'font' | 'size' | 'color' | 'highlight', string>>;
type Run = { start: number; end: number; text: string; style: Styles };
type Report = (lost: string) => void;
export type Preserve = { keep: boolean; report: Report };

// Markdown can say bold, italic and strike, so a rewrite without them means it. These it cannot say.
const carried = ['font', 'size', 'color', 'highlight', 'underline'] as const;
type Carried = (typeof carried)[number];
const spanProperties = { font: 'font-family', size: 'font-size', color: 'color', highlight: 'background-color' } as const;
const blockProperties = { align: 'text-align', spacing: 'line-height', indent: 'margin-inline-start' } as const;
const markTags: Record<string, keyof Styles> = { STRONG: 'bold', B: 'bold', EM: 'italic', I: 'italic', U: 'underline', S: 'strike', STRIKE: 'strike', DEL: 'strike' };

// Offsets are UTF-16 offsets into a block's text, independent of editor positions.
export function textRange(block: Element, start: number, end: number) {
  const slices: { text: Text; from: number; to: number }[] = [];
  let offset = 0;
  for (const text of textNodes(block)) {
    const next = offset + text.data.length;
    if (start < next && end > offset) {
      slices.push({ text, from: Math.max(0, start - offset), to: Math.min(text.data.length, end - offset) });
    }
    offset = next;
  }
  return slices;
}

function textNodes(block: Element) {
  const walker = block.ownerDocument.createTreeWalker(block, 4);
  const found: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node as Text);
  return found;
}

function elementStyles(element: HTMLElement): Styles {
  const found: Styles = {};
  const mark = markTags[element.tagName];
  if (mark) found[mark] = 'yes';
  for (const [name, property] of Object.entries(spanProperties)) {
    const value = element.style?.getPropertyValue(property);
    if (value) found[name as keyof Styles] = value;
  }
  return found;
}

/** The nearest element wins, as it does on screen. */
function textStyle(node: Text, block: Element) {
  let style: Styles = {};
  for (let element = node.parentElement; element; element = element === block ? null : element.parentElement) {
    style = { ...elementStyles(element), ...style };
  }
  return style;
}

function runs(block: Element, from = 0, to = Infinity) {
  const found: Run[] = [];
  let offset = 0;
  for (const node of textNodes(block)) {
    const start = Math.max(offset, from);
    const end = Math.min(offset + node.data.length, to);
    offset += node.data.length;
    if (start >= end) continue;
    addRun(found, { start, end, text: node.data.slice(start - offset + node.data.length, end - offset + node.data.length), style: textStyle(node, block) });
  }
  return found;
}

function addRun(found: Run[], run: Run) {
  const last = found.at(-1);
  if (last && JSON.stringify(last.style) === JSON.stringify(run.style)) {
    last.end = run.end;
    last.text += run.text;
  } else found.push(run);
}

function uniform(source: Run[], property: Carried) {
  const written = source.filter(run => run.text.trim());
  const value = written[0]?.style[property];
  return written.every(run => run.style[property] === value) ? value : undefined;
}

/** Adjacent runs that share a value, however their other styles differ. */
function stretches(source: Run[], property: Carried) {
  const found: { value: string; text: string; end: number }[] = [];
  for (const { style, text, start, end } of source) {
    const value = style[property];
    if (!value || !text.trim()) continue;
    const last = found.at(-1);
    if (last?.value === value && last.end === start) {
      last.text += text;
      last.end = end;
    } else found.push({ value, text, end });
  }
  return found;
}

function typefaceSpan(node: Text, block: Element, property: string, value: string) {
  const outer = node.parentElement!.closest<HTMLElement>('span[style]');
  const inside = outer && block.contains(outer);
  if (inside && outer.textContent === node.data) return outer.style.setProperty(property, value);
  const span = block.ownerDocument.createElement('span');
  // The editor's typeface mark cannot nest, so an inner span repeats the outer styles.
  if (inside) span.setAttribute('style', outer.getAttribute('style')!);
  span.style.setProperty(property, value);
  node.replaceWith(span);
  span.append(node);
}

function styleText(node: Text, block: Element, property: Carried, value: string) {
  if (property !== 'highlight' && property !== 'underline') return typefaceSpan(node, block, spanProperties[property], value);
  const mark = block.ownerDocument.createElement(property === 'highlight' ? 'mark' : 'u');
  if (property === 'highlight') mark.setAttribute('style', `background-color: ${value}`);
  node.replaceWith(mark);
  mark.append(node);
}

// The server-side DOM has no Text.splitText.
function split(text: Text, at: number) {
  const tail = text.ownerDocument.createTextNode(text.data.slice(at));
  text.data = text.data.slice(0, at);
  text.after(tail);
  return tail;
}

function isolate({ text, from, to }: ReturnType<typeof textRange>[number]) {
  if (to < text.data.length) split(text, to);
  return from ? split(text, from) : text;
}

function apply(block: Element, { from, to }: { from: number; to: number }, property: Carried, value: string) {
  for (const slice of textRange(block, from, to)) {
    const node = isolate(slice);
    if (node.data.trim() && !textStyle(node, block)[property]) styleText(node, block, property, value);
  }
}

function quote(text: string) {
  const trimmed = text.trim();
  return JSON.stringify(trimmed.length > 60 ? trimmed.slice(0, 60) + '…' : trimmed);
}

/** Find a stretch of old text once in the new range. Ambiguous text is not guessed at. */
function place(block: Element, range: { from: number; to: number }, text: string) {
  const within = (block.textContent ?? '').slice(range.from, range.to);
  const needle = text.trim();
  const at = within.indexOf(needle);
  if (at < 0 || within.indexOf(needle, at + 1) >= 0) return undefined;
  return { from: range.from + at, to: range.from + at + needle.length };
}

type Target = { block: Element; range: { from: number; to: number }; after: Run[] };

/** Carry the old runs' styles onto `range` of the rewritten block. */
function restoreRuns(source: Run[], block: Element, range: { from: number; to: number }, preserve: Preserve) {
  const target = { block, range, after: runs(block, range.from, range.to) };
  for (const property of carried) {
    const whole = uniform(source, property);
    if (whole && preserve.keep) apply(block, range, property, whole);
    else restoreStretches(source, target, property, preserve);
  }
}

function restoreStretches(source: Run[], { block, range, after }: Target, property: Carried, { keep, report }: Preserve) {
  for (const { value, text } of stretches(source, property)) {
    const found = keep ? place(block, range, text) : undefined;
    if (found) apply(block, found, property, value);
    else if (!hasStyle(after, property, value, text)) report(`${label(property, value)} on ${quote(text)}`);
  }
}

const label = (property: string, value: string) => value === 'yes' ? property : `${property} ${value}`;

/** The new content may already carry the style itself. */
function hasStyle(after: Run[], property: Carried, value: string, text: string) {
  return after.some(run => run.style[property] === value && run.text.includes(text.trim()));
}

function isLeaf(element: Element) {
  return element.matches(textBlocks) && !element.querySelector(textBlocks);
}

function leafBlocks(elements: readonly Element[]) {
  return elements.flatMap(element => isLeaf(element) ? [element]
    : Array.from(element.querySelectorAll(textBlocks)).filter(isLeaf)) as HTMLElement[];
}

function kind(block: Element) {
  return `${block.parentElement?.closest('li,td,th')?.tagName ?? ''}/${block.tagName}`;
}

/** Pair by identical text first, then by position among blocks of the same kind. */
function pairBlocks(before: HTMLElement[], after: HTMLElement[]) {
  const pairs = new Map<HTMLElement, HTMLElement>();
  const free = new Set(after);
  const pair = (matches: (old: Element, next: Element) => boolean) => {
    for (const old of before) {
      if (pairs.has(old)) continue;
      const next = [...free].find(candidate => matches(old, candidate));
      if (!next) continue;
      pairs.set(old, next);
      free.delete(next);
    }
  };
  pair((old, next) => kind(old) === kind(next) && old.textContent === next.textContent);
  pair((old, next) => kind(old) === kind(next));
  return { pairs, free };
}

function restoreBlockStyle(old: HTMLElement, next: HTMLElement | undefined, { keep, report }: Preserve) {
  for (const [name, property] of Object.entries(blockProperties)) {
    const value = old.style.getPropertyValue(property);
    if (!value || next?.style.getPropertyValue(property) === value) continue;
    if (next && keep) {
      if (!next.style.getPropertyValue(property)) next.style.setProperty(property, value);
    } else report(`${name} ${value} on ${quote(old.textContent ?? '')}`);
  }
}

/** Added paragraphs take whatever every old block of their kind had. */
function spreadShared(before: HTMLElement[], added: Iterable<HTMLElement>) {
  for (const next of added) {
    const peers = before.filter(old => kind(old) === kind(next));
    if (!peers.length) continue;
    shareBlockStyle(peers, next);
    shareRunStyle(peers, next);
  }
}

function shareBlockStyle(peers: HTMLElement[], next: HTMLElement) {
  for (const property of Object.values(blockProperties)) {
    const values = new Set(peers.map(old => old.style.getPropertyValue(property)));
    const [value] = values;
    if (values.size === 1 && value && !next.style.getPropertyValue(property)) next.style.setProperty(property, value);
  }
}

function shareRunStyle(peers: HTMLElement[], next: HTMLElement) {
  const source = peers.flatMap(old => runs(old));
  for (const property of carried) {
    const value = uniform(source, property);
    if (value) apply(next, { from: 0, to: next.textContent?.length ?? 0 }, property, value);
  }
}

function restoreBlocks(before: HTMLElement[], pairs: Map<HTMLElement, HTMLElement>, preserve: Preserve) {
  for (const old of before) {
    const next = pairs.get(old);
    restoreBlockStyle(old, next, preserve);
    if (next) restoreRuns(runs(old), next, { from: 0, to: next.textContent?.length ?? 0 }, preserve);
    else reportRuns(runs(old), preserve.report);
  }
}

function reportRuns(source: Run[], report: Report) {
  for (const property of carried) {
    for (const { value, text } of stretches(source, property)) report(`${label(property, value)} on ${quote(text)}`);
  }
}

function withSelf(element: Element, selector: string) {
  return [...(element.matches(selector) ? [element] : []), ...element.querySelectorAll(selector)];
}

const pictureKey = (picture: Element) => picture.getAttribute('src') ?? picture.getAttribute('data-library-image');
const pictureName = (picture: Element) => picture.getAttribute('alt') || picture.getAttribute('aria-label') || 'without a description';

/** A block holding only pictures moves whole, keeping its alignment; others move into the paired block. */
function keepPictures(before: Element[], content: DocumentFragment, pairs: Map<HTMLElement, HTMLElement>, { keep, report }: Preserve) {
  const present = new Set(Array.from(content.querySelectorAll(pictures), pictureKey));
  for (const [index, element] of before.entries()) {
    const all = withSelf(element, pictures);
    const missing = all.filter(picture => !present.has(pictureKey(picture)));
    if (!missing.length) continue;
    if (!keep) missing.forEach(picture => report(`picture ${quote(pictureName(picture))}`));
    // Copies, because the caller removes the old blocks after this.
    else if (!element.textContent?.trim() && missing.length === all.length) content.insertBefore(element.cloneNode(true), content.children[index] ?? null);
    else moveIntoText(missing, index, content, pairs);
  }
}

function moveIntoText(missing: Element[], index: number, content: DocumentFragment, pairs: Map<HTMLElement, HTMLElement>) {
  const top = content.children[Math.min(index, content.children.length - 1)]!;
  for (const picture of missing) {
    const home = picture.closest(textBlocks) as HTMLElement | null;
    const target = (home && pairs.get(home)) ?? leafBlocks([top]).at(-1) ?? top;
    target.append(picture.cloneNode(true));
  }
}

const otherContent = { comment: 'span[data-document-comment]', footnote: 'sup[data-footnote]', table: 'table', 'page break': '[data-page-break]' };

function reportDropped(before: Element[], content: DocumentFragment, report: Report) {
  for (const [name, selector] of Object.entries(otherContent)) {
    const lost = before.flatMap(element => withSelf(element, selector)).length - content.querySelectorAll(selector).length;
    if (lost > 0) report(`${lost} ${name}${lost > 1 ? 's' : ''}`);
  }
}

/** Carry formatting and pictures from the blocks a section replacement removes into its new content. */
export function carryFormatting(before: Element[], content: DocumentFragment, preserve: Preserve) {
  // Picture-only blocks move whole, so they take no part in pairing text.
  const old = leafBlocks(before).filter(block => block.textContent?.trim());
  const { pairs, free } = pairBlocks(old, leafBlocks(Array.from(content.children)));
  restoreBlocks(old, pairs, preserve);
  if (preserve.keep) spreadShared(old, free);
  reportDropped(before, content, preserve.report);
  keepPictures(before, content, pairs, preserve);
}

/** Note what a rewrite of `start`..`end` in a block holds; call the result once the replacement is in. */
export function captureSelection(block: Element, start: number, end: number) {
  const source = runs(block, start, end);
  const held = Array.from(block.querySelectorAll(pictures));
  return (replacement: readonly Node[], preserve: Preserve) => {
    const length = replacement.reduce((sum, node) => sum + (node.textContent?.length ?? 0), 0);
    const last = replacement.at(-1) as ChildNode | undefined;
    const removed = held.filter(picture => !block.contains(picture));
    if (preserve.keep) last?.after(...removed);
    else removed.forEach(picture => preserve.report(`picture ${quote(pictureName(picture))}`));
    restoreRuns(source, block, { from: start, to: start + length }, preserve);
  };
}

const readLimits = { entries: 100, runs: 12, text: 60, characters: 12_000 };

export type FormattedBlock = {
  section: number; type: string; text: string; align?: string; spacing?: string; indent?: string;
  runs?: Array<Styles & { text: string }>; pictures?: string[];
};

const clip = (text: string) => text.length > readLimits.text ? text.slice(0, readLimits.text) + '…' : text;

function formattedRuns(block: Element) {
  return runs(block).filter(run => run.text.trim() && Object.keys(run.style).length)
    .map(run => ({ text: clip(run.text), ...run.style }));
}

function describeBlock(block: HTMLElement, section: number): { entry: FormattedBlock; clipped: boolean } | undefined {
  const styles = Object.fromEntries(Object.entries(blockProperties).flatMap(([name, property]) => {
    const value = block.style.getPropertyValue(property);
    return value ? [[name, value]] : [];
  }));
  const styled = formattedRuns(block);
  const held = withSelf(block, pictures).map(picture => clip(pictureName(picture)));
  if (!Object.keys(styles).length && !styled.length && !held.length) return undefined;
  const entry = { section, type: block.tagName.toLowerCase(), text: clip(block.textContent ?? ''), ...styles,
    ...(styled.length && { runs: styled.slice(0, readLimits.runs) }), ...(held.length && { pictures: held }) };
  return { entry, clipped: styled.length > readLimits.runs };
}

/** Each block with its section number, counted as doc.read numbers headings. */
function sectionedBlocks(root: Element) {
  let section = 0;
  return Array.from(root.children).flatMap(element => {
    if (element.matches(headings)) section += 1;
    const blocks = leafBlocks([element]);
    return (blocks.length ? blocks : [element as HTMLElement]).map(block => ({ block, section }));
  });
}

/** Formatting and pictures by block, bounded so a long document stays a small result. */
export function describeFormatting(root: Element, only?: number) {
  const formatting: FormattedBlock[] = [];
  let size = 0;
  let truncated = false;
  for (const { block, section } of sectionedBlocks(root)) {
    if (only !== undefined && section !== only) continue;
    const found = describeBlock(block, section);
    if (!found) continue;
    size += JSON.stringify(found.entry).length;
    if (formatting.length === readLimits.entries || size > readLimits.characters) return { formatting, formattingTruncated: true };
    formatting.push(found.entry);
    truncated ||= found.clipped;
  }
  return { formatting, formattingTruncated: truncated };
}
