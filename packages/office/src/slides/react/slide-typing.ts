/**
 * Typing on a rendered slide. The editor reaches into a same-origin frame that runs no script of its own, makes the
 * slide's marked text editable and writes what is typed back: into the slide's HTML by replacing only that text,
 * or into the structured field the element shows. Only plain strings cross from the frame to the slide.
 */
import { slideContent, type SlideContent } from '../../slides.js';
import { encodeText, fieldStampAttribute, readField, textStampAttribute, writeField } from '../typed-text.js';

export type TypingRect = { x: number; y: number; width: number; height: number };

/** A piece of text that cannot be typed over in place: a run between inline elements, or a label inside SVG. */
export type TypingRun = {
  value: string;
  multiline: boolean;
  /** A whole element's text, which wraps as it does on the slide. */
  wraps?: boolean;
  /** In the frame's own coordinates. */
  rect: TypingRect;
  fontSize: number;
  /** How the slide draws the text, so that the input over it reads the same. */
  font: { fontFamily: string; fontWeight: string; fontStyle: string };
  /** Hides the frame's own text while the input lies over it, and returns what shows it again. */
  cover(): () => void;
  /** Writes the text and returns what the slide now holds, which is the earlier value when the new one is refused. */
  type(value: string): string;
};

/** A place the editor lays its own input over, in a frame where it cannot type in place. */
export type TypingTarget = { key: string; rect: TypingRect; run(): TypingRun };

export type SlideTypingHost = {
  /** What the frame was drawn from, and so what its marks point into. */
  content: SlideContent;
  /** What the editor holds now, which a rewrite from elsewhere changes while the frame still shows the old text. */
  current(): SlideContent;
  /** False where CSS zoom does not reach inside the frame, so a caret there would land in the wrong place. */
  zoomed: boolean;
  /** False while an action is pending, the draft is stale, or the frame is about to be replaced. */
  canType(): boolean;
  commit(content: SlideContent): void;
  openRun(run: TypingRun): void;
};

const runMarker = 'data-jini-typing';
const styles = `[contenteditable],[${runMarker}]{cursor:text}
[contenteditable]:hover,[${runMarker}]:hover{outline:2px dashed #3b82f6;outline-offset:2px}
[contenteditable]:focus,[${runMarker}]:focus-visible{outline:2px solid #3b82f6;outline-offset:2px}
[${fieldStampAttribute}]:empty{min-height:1em;outline:1px dashed #3b82f6}`;

const ink = /[^\t\n\f\r ]/u;
const leadingSpace = /^[\t\n\f\r ]*/u;
const lineBreaks = /[\r\n]+/gu;

type Field = { element: HTMLElement; value: string; multiline: boolean; write(typed: string): boolean };
/** `start`/`end` are offsets into the slide's HTML. The edges are the white space around the words as first drawn. */
type Run = {
  element: Element; node: Node; start: number; end: number; nbsp: boolean; multiline: boolean;
  source: Edges; drawn: Edges;
};
type Edges = { lead: string; tail: string };

const isTextNode = (node: Node) => node.nodeType === 3;

/** The white space the text ends with, found from the end so a long run inside the text is not rescanned. */
function trailingSpaceOf(text: string) {
  let start = text.length;
  while (start > 0 && '\t\n\f\r '.includes(text[start - 1]!)) start -= 1;
  return text.slice(start);
}

const edges = (text: string, multiline: boolean): Edges => multiline ? { lead: '', tail: '' }
  : { lead: leadingSpace.exec(text)![0], tail: trailingSpaceOf(text) };

function trimSpace(text: string) {
  const led = text.replace(leadingSpace, '');
  return led.slice(0, led.length - trailingSpaceOf(led).length);
}

/** The element's text as typed. Browsers add a trailing line break to hold the caret, which is not part of it. */
function readText(element: Node) {
  const read = (node: Node): string => {
    if (isTextNode(node)) return node.nodeValue ?? '';
    return node.nodeName.toUpperCase() === 'BR' ? '\n' : [...node.childNodes].map(read).join('');
  };
  const text = read(element);
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

function computed(element: Element) {
  return element.ownerDocument.defaultView?.getComputedStyle?.(element);
}

/** WebKit does not run a parent's listeners in a frame without scripts, so typing inside one would be lost. */
function reportsEvents(doc: Document) {
  let heard = false;
  const listen = () => { heard = true; };
  const Probe = doc.defaultView?.Event ?? Event;
  doc.addEventListener('jini-typing-probe', listen);
  doc.dispatchEvent(new Probe('jini-typing-probe'));
  doc.removeEventListener('jini-typing-probe', listen);
  return heard;
}

const plainRect = (box: DOMRect | undefined): TypingRect =>
  ({ x: box?.x ?? 0, y: box?.y ?? 0, width: box?.width ?? 0, height: box?.height ?? 0 });

function rectOf(run: Run): TypingRect {
  const range = run.element.ownerDocument.createRange?.();
  range?.selectNodeContents(run.node);
  return plainRect(range?.getBoundingClientRect?.() ?? run.element.getBoundingClientRect?.());
}

/** As drawn: an SVG's view box scales its labels without changing their computed size. */
function fontSizeOf(element: Element) {
  const matrix = (element as Partial<SVGGraphicsElement>).getScreenCTM?.();
  return (Number.parseFloat(computed(element)?.fontSize ?? '') || 16) * (matrix ? Math.hypot(matrix.a, matrix.b) : 1);
}

/** Wraps only this run of text, so the words around it stay in view. The wrapper is taken out again afterwards. */
function coverRun({ element, node }: Run) {
  const page = element.ownerDocument;
  const cover = element.namespaceURI?.endsWith('/svg') ? page.createElementNS(element.namespaceURI, 'tspan') : page.createElement('span');
  cover.setAttribute('style', 'visibility:hidden');
  element.insertBefore(cover, node);
  cover.append(node);
  return () => cover.replaceWith(node);
}

function fontOf(element: Element): TypingRun['font'] {
  const { fontFamily = '', fontWeight = '', fontStyle = '' } = computed(element) ?? {};
  return { fontFamily, fontWeight, fontStyle };
}

/** Whether the mark names a range of this source that reads as exactly this text. */
function holds(doc: Document, source: string, [start, end]: [number, number], text: string) {
  if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
  if (start < 0 || start >= end || end > source.length) return false;
  const read = doc.createElement('template');
  read.innerHTML = source.slice(start, end);
  return read.content.textContent === text;
}

/** The run under the pointer, or the closest one. */
function nearest(runs: readonly Run[], x: number, y: number) {
  const distance = (run: Run) => {
    const { x: left, y: top, width, height } = rectOf(run);
    return Math.hypot(Math.max(left - x, 0, x - left - width), Math.max(top - y, 0, y - top - height));
  };
  return runs.reduce((best, run) => distance(run) < distance(best) ? run : best);
}

/** The slide as the frame has written it so far, and where each run of marked text now sits in its HTML. */
function createSlideWriter({ content, current, canType, commit }: Pick<SlideTypingHost, 'content' | 'current' | 'canType' | 'commit'>) {
  let written = content;
  const runs: Run[] = [];

  const save = (next: SlideContent) => {
    // The assistant can rewrite a slide while it is typed on, and the marks fit only the text they were drawn from.
    if (!canType() || JSON.stringify(current()) !== JSON.stringify(written)) return false;
    if (!slideContent.safeParse(next).success) return false;
    written = next;
    commit(next);
    return true;
  };

  /** `words` is the text without the source's own indentation, which is kept around it. */
  function writeRun(run: Run, words: string) {
    if (written.layout !== 'html') return false;
    const source = written.html;
    // Browsers type non-breaking spaces to hold the caret. Keep them only where the author already used one.
    const value = run.nbsp ? words : words.replaceAll('\u00a0', ' ');
    const text = run.source.lead + encodeText(value) + run.source.tail;
    if (!save({ ...written, html: source.slice(0, run.start) + text + source.slice(run.end) })) return false;
    const shift = run.start + text.length - run.end;
    for (const other of runs) if (other.start > run.start) { other.start += shift; other.end += shift; }
    run.end += shift;
    return true;
  }

  return { runs, save, writeRun, written: () => written };
}

type SlideWriter = ReturnType<typeof createSlideWriter>;

const preformatted = (element: Element) => computed(element)?.whiteSpace?.startsWith('pre') ?? false;

function addField(fields: Map<Element, Field>, { element, multiline, write }: Omit<Field, 'value'>) {
  fields.set(element, { element, value: readText(element), multiline, write });
}

/** The elements that show one structured field of the slide. */
function collectStructuredFields(doc: Document, writer: SlideWriter, fields: Map<Element, Field>) {
  for (const element of doc.querySelectorAll<HTMLElement>(`[${fieldStampAttribute}]`)) {
    const name = element.getAttribute(fieldStampAttribute)!;
    // Anything the page changed on the way stays read-only.
    if (element.children.length || element.textContent !== readField(writer.written(), name)) continue;
    addField(fields, { element, multiline: preformatted(element), write: (typed) => writer.save(writeField(writer.written(), name, typed)) });
  }
}

/** The element's runs of marked text, or nothing when the page no longer matches the source it was marked from. */
function markedRuns(element: HTMLElement, source: string): Run[] | undefined {
  const stamps = element.getAttribute(textStampAttribute)!.split(' ').map((stamp) => stamp.split(':').map(Number) as [number, number]);
  const texts = [...element.childNodes].filter((node) => isTextNode(node) && ink.test(node.nodeValue ?? ''));
  if (texts.length !== stamps.length || texts.some((node, index) => !holds(element.ownerDocument, source, stamps[index]!, node.nodeValue!))) return undefined;
  const multiline = preformatted(element);
  return texts.map((node, index): Run => {
    const [start, end] = stamps[index]!;
    return {
      element, node, multiline, start, end, nbsp: node.nodeValue!.includes('\u00a0'),
      source: edges(source.slice(start, end), multiline), drawn: edges(node.nodeValue!, multiline),
    };
  });
}

/** Marked HTML text: an element holding only its words becomes a field; the rest are returned as runs to open. */
function collectMarkedText(doc: Document, writer: SlideWriter, fields: Map<Element, Field>) {
  const mixed = new Map<Element, Run[]>();
  const content = writer.written();
  if (content.layout !== 'html') return mixed;
  for (const element of doc.querySelectorAll<HTMLElement>(`[${textStampAttribute}]`)) {
    const own = markedRuns(element, content.html);
    if (!own) continue;
    writer.runs.push(...own);
    if (element.childNodes.length === 1 && !element.closest('svg')) {
      const run = own[0]!;
      const multiline = run.multiline;
      addField(fields, { element, multiline, write: (typed) => writer.writeRun(run, multiline ? typed : trimSpace(typed)) });
    }
    else mixed.set(element, own);
  }
  return mixed;
}

const heldWords = (run: Run) => (run.node.nodeValue ?? '').slice(run.drawn.lead.length, (run.node.nodeValue ?? '').length - run.drawn.tail.length);

function typingRun(writer: SlideWriter, run: Run): TypingRun {
  let value = heldWords(run);
  return {
    value, multiline: run.multiline, rect: rectOf(run), fontSize: fontSizeOf(run.element), font: fontOf(run.element),
    cover: () => coverRun(run),
    type(next) {
      if (writer.writeRun(run, next)) {
        value = next;
        run.node.nodeValue = run.drawn.lead + next + run.drawn.tail;
      }
      return value;
    },
  };
}

function wholeField(entry: Field): TypingRun {
  return {
    value: entry.value, multiline: entry.multiline, wraps: true, rect: plainRect(entry.element.getBoundingClientRect?.()),
    fontSize: fontSizeOf(entry.element), font: fontOf(entry.element),
    cover() {
      const held = entry.element.style.visibility;
      entry.element.style.visibility = 'hidden';
      return () => { entry.element.style.visibility = held; };
    },
    type(next) {
      if (entry.write(next)) {
        entry.value = next;
        entry.element.textContent = next;
      }
      return entry.value;
    },
  };
}

/** 4 is `Node.DOCUMENT_POSITION_FOLLOWING`. */
function documentOrder(a: Element, b: Element) {
  if (a === b) return 0;
  return a.compareDocumentPosition(b) & 4 ? -1 : 1;
}

function overlayPlaces(writer: SlideWriter, fields: Map<Element, Field>, mixed: Map<Element, Run[]>) {
  // In the order the slide reads, so that tabbing through the places follows it.
  const places = [
    ...[...fields.values()].map((entry) => ({ element: entry.element as Element, rect: () => plainRect(entry.element.getBoundingClientRect?.()), run: () => wholeField(entry) })),
    ...[...mixed.values()].flat().map((run) => ({ element: run.element, rect: () => rectOf(run), run: () => typingRun(writer, run) })),
  ].sort((a, b) => documentOrder(a.element, b.element));
  return (): TypingTarget[] => places.map(({ rect, run }, index) => ({ key: `place:${index}`, rect: rect(), run }));
}

function openToTyping(fields: Map<Element, Field>, mixed: Map<Element, Run[]>) {
  for (const { element } of fields.values()) {
    // Browsers force preserved white space on plain-text editing, which would reflow the slide.
    const whiteSpace = computed(element)?.whiteSpace;
    element.setAttribute('contenteditable', 'plaintext-only');
    element.setAttribute('spellcheck', 'true');
    if (whiteSpace) element.style.whiteSpace = whiteSpace;
  }
  for (const element of mixed.keys()) {
    element.setAttribute(runMarker, '');
    element.setAttribute('tabindex', '0');
  }
}

function listenForText(doc: Document, fields: Map<Element, Field>, canType: SlideTypingHost['canType']) {
  doc.addEventListener('beforeinput', (event) => {
    if (fields.has(event.target as Element) && !canType()) event.preventDefault();
  });
  doc.addEventListener('input', (event) => {
    const element = event.target as HTMLElement;
    const entry = fields.get(element);
    if (!entry) return;
    const typed = readText(element);
    if (typed === entry.value) return;
    if (entry.write(typed)) entry.value = typed;
    else {
      // Refused, for example past the field's length limit: put the words back with the caret after them.
      element.textContent = entry.value;
      doc.getSelection?.()?.selectAllChildren(element);
      doc.getSelection?.()?.collapseToEnd();
    }
  });
  // Only the words of a paste go in, and nothing can be dropped onto the slide.
  doc.addEventListener('paste', (event) => {
    event.preventDefault();
    const entry = fields.get((event.target as Element).closest?.('[contenteditable]') as Element);
    const pasted = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '';
    if (entry && pasted && canType()) doc.execCommand?.('insertText', false, entry.multiline ? pasted : pasted.replace(lineBreaks, ' '));
  });
  doc.addEventListener('drop', (event) => event.preventDefault());
}

function listenForOpening(doc: Document, fields: Map<Element, Field>, mixed: Map<Element, Run[]>, open: (element: Element, x?: number, y?: number) => void) {
  doc.addEventListener('keydown', (event) => {
    const { key, isComposing, target } = event as KeyboardEvent;
    const element = target as HTMLElement;
    const entry = fields.get(element);
    if (entry) {
      if (key === 'Escape' || (key === 'Enter' && !entry.multiline && !isComposing)) {
        event.preventDefault();
        element.blur?.();
      }
      return;
    }
    if ((key === 'Enter' || key === ' ') && mixed.has(element)) {
      event.preventDefault();
      open(element);
    }
  });
  doc.addEventListener('click', (event) => {
    const element = (event.target as Element).closest?.(`[contenteditable],[${runMarker}]`);
    if (element?.hasAttribute(runMarker)) open(element, (event as MouseEvent).clientX, (event as MouseEvent).clientY);
  });
}

/**
 * Returns nothing when the text can be typed over inside the frame. Where it cannot, returns the places for the
 * editor to lay its own input over, which needs no events from the frame.
 */
export function bindSlideTyping(doc: Document, { content, current, zoomed, canType, commit, openRun }: SlideTypingHost) {
  const inPlace = zoomed && reportsEvents(doc);
  const writer = createSlideWriter({ content, current, canType, commit });
  const fields = new Map<Element, Field>();
  collectStructuredFields(doc, writer, fields);
  const mixed = collectMarkedText(doc, writer, fields);

  const style = doc.createElement('style');
  style.textContent = styles;
  doc.head.append(style);

  if (!inPlace) return overlayPlaces(writer, fields, mixed);

  openToTyping(fields, mixed);
  listenForText(doc, fields, canType);
  listenForOpening(doc, fields, mixed, (element, x, y) => {
    const own = mixed.get(element);
    if (own && canType()) openRun(typingRun(writer, x === undefined ? own[0]! : nearest(own, x, y!)));
  });
  return undefined;
}
