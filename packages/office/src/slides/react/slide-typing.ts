/**
 * Typing on a rendered slide. The editor reaches into a same-origin frame that runs no script of its own, makes the
 * slide's marked text editable and writes what is typed back: into the slide's HTML by replacing only that text's
 * bytes, or into the structured field the element shows.
 */
import { slideContent, type SlideContent } from '../../slides.js';
import { encodeText, fieldStampAttribute, readField, textStampAttribute, writeField } from '../typed-text.js';

export type TypingRect = { x: number; y: number; width: number; height: number };

/** A piece of text that cannot be typed over in place: a run between inline elements, or a label inside SVG. */
export type TypingRun = {
  value: string;
  multiline: boolean;
  /** In the frame's own coordinates. */
  rect: TypingRect;
  fontSize: number;
  /** Writes the text and returns what the slide now holds, which is the earlier value when the new one is refused. */
  type(value: string): string;
};

export type SlideTypingHost = {
  content: SlideContent;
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
const trailingSpace = /[\t\n\f\r ]*$/u;

type Field = { value: string; multiline: boolean; write(typed: string): boolean };
/** `start`/`end` are offsets into the slide's HTML. The edges are the white space around the words as first drawn. */
type Run = {
  element: Element; node: Node; start: number; end: number; nbsp: boolean; multiline: boolean;
  source: Edges; drawn: Edges;
};
type Edges = { lead: string; tail: string };

const isTextNode = (node: Node) => node.nodeType === 3;
const edges = (text: string, multiline: boolean): Edges => multiline ? { lead: '', tail: '' }
  : { lead: leadingSpace.exec(text)![0], tail: trailingSpace.exec(text)![0] };

/** The element's text as typed. Browsers add a trailing line break to hold the caret, which is not part of it. */
function readText(element: Node) {
  const read = (node: Node): string => isTextNode(node) ? node.nodeValue ?? ''
    : node.nodeName.toUpperCase() === 'BR' ? '\n' : [...node.childNodes].map(read).join('');
  const text = read(element);
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

function computed(element: Element) {
  return element.ownerDocument.defaultView?.getComputedStyle?.(element);
}

/** WebKit does not run a parent's listeners in a frame without scripts, so typing there would be lost. */
function reportsEvents(doc: Document) {
  let heard = false;
  const listen = () => { heard = true; };
  const Probe = doc.defaultView?.Event ?? Event;
  doc.addEventListener('jini-typing-probe', listen);
  doc.dispatchEvent(new Probe('jini-typing-probe'));
  doc.removeEventListener('jini-typing-probe', listen);
  return heard;
}

function rectOf(run: Run): TypingRect {
  const range = run.element.ownerDocument.createRange?.();
  range?.selectNodeContents(run.node);
  const box = range?.getBoundingClientRect?.() ?? run.element.getBoundingClientRect?.();
  return { x: box?.x ?? 0, y: box?.y ?? 0, width: box?.width ?? 0, height: box?.height ?? 0 };
}

/** The run under the pointer, or the closest one. */
function nearest(runs: readonly Run[], x: number, y: number) {
  const distance = (run: Run) => {
    const { x: left, y: top, width, height } = rectOf(run);
    return Math.hypot(Math.max(left - x, 0, x - left - width), Math.max(top - y, 0, y - top - height));
  };
  return runs.reduce((best, run) => distance(run) < distance(best) ? run : best);
}

/** Returns false, leaving the frame untouched, when this browser cannot report typing from it. */
export function bindSlideTyping(doc: Document, { content, canType, commit, openRun }: SlideTypingHost) {
  if (!reportsEvents(doc)) return false;
  let current = content;
  const fields = new Map<Element, Field>();
  const mixed = new Map<Element, Run[]>();
  const runs: Run[] = [];

  const save = (next: SlideContent) => {
    if (!slideContent.safeParse(next).success) return false;
    current = next;
    commit(next);
    return true;
  };

  /** `words` is the text without the source's own indentation, which is kept around it. */
  function writeRun(run: Run, words: string) {
    if (current.layout !== 'html') return false;
    const source = current.html;
    // Browsers type non-breaking spaces to hold the caret. Keep them only where the author already used one.
    const value = run.nbsp ? words : words.replaceAll('\u00a0', ' ');
    const text = run.source.lead + encodeText(value) + run.source.tail;
    if (!save({ ...current, html: source.slice(0, run.start) + text + source.slice(run.end) })) return false;
    const shift = run.start + text.length - run.end;
    for (const other of runs) if (other.start > run.start) { other.start += shift; other.end += shift; }
    run.end += shift;
    return true;
  }

  function editInPlace(element: HTMLElement, multiline: boolean, write: Field['write']) {
    // Browsers force preserved white space on plain-text editing, which would reflow the slide.
    const whiteSpace = computed(element)?.whiteSpace;
    element.setAttribute('contenteditable', 'plaintext-only');
    element.setAttribute('spellcheck', 'true');
    if (whiteSpace) element.style.whiteSpace = whiteSpace;
    fields.set(element, { value: readText(element), multiline, write });
  }

  const preformatted = (element: Element) => computed(element)?.whiteSpace?.startsWith('pre') ?? false;

  for (const element of doc.querySelectorAll<HTMLElement>(`[${fieldStampAttribute}]`)) {
    const name = element.getAttribute(fieldStampAttribute)!;
    // Anything the page changed on the way, such as a Library token, stays read-only.
    if (element.children.length || element.textContent !== readField(current, name)) continue;
    editInPlace(element, preformatted(element), (typed) => save(writeField(current, name, typed)));
  }

  for (const element of current.layout === 'html' ? doc.querySelectorAll<HTMLElement>(`[${textStampAttribute}]`) : []) {
    const stamps = element.getAttribute(textStampAttribute)!.split(' ').map((stamp) => stamp.split(':').map(Number) as [number, number, number]);
    const texts = [...element.childNodes].filter((node) => isTextNode(node) && ink.test(node.nodeValue ?? ''));
    if (texts.length !== stamps.length || texts.some((node, index) => node.nodeValue!.length !== stamps[index]![2])) continue;
    const multiline = preformatted(element);
    const source = current.layout === 'html' ? current.html : '';
    const own = texts.map((node, index): Run => {
      const [start, end] = stamps[index]!;
      return {
        element, node, multiline, start, end, nbsp: node.nodeValue!.includes('\u00a0'),
        source: edges(source.slice(start, end), multiline), drawn: edges(node.nodeValue!, multiline),
      };
    });
    runs.push(...own);
    if (element.childNodes.length === 1 && !element.closest('svg')) {
      const run = own[0]!;
      editInPlace(element, multiline, (typed) => writeRun(run, multiline ? typed : typed.replace(leadingSpace, '').replace(trailingSpace, '')));
    }
    else {
      mixed.set(element, own);
      element.setAttribute(runMarker, '');
      element.setAttribute('tabindex', '0');
    }
  }

  function open(element: Element, x?: number, y?: number) {
    const own = mixed.get(element);
    if (!own || !canType()) return;
    const run = x === undefined ? own[0]! : nearest(own, x, y!);
    const { lead, tail } = run.drawn;
    const held = run.node.nodeValue ?? '';
    let value = held.slice(lead.length, held.length - tail.length);
    openRun({
      value, multiline: run.multiline, rect: rectOf(run), fontSize: Number.parseFloat(computed(element)?.fontSize ?? '') || 16,
      type(next) {
        if (canType() && writeRun(run, next)) {
          value = next;
          run.node.nodeValue = lead + next + tail;
        }
        return value;
      },
    });
  }

  const style = doc.createElement('style');
  style.textContent = styles;
  doc.head.append(style);

  doc.addEventListener('beforeinput', (event) => {
    if (fields.has(event.target as Element) && !canType()) event.preventDefault();
  });
  doc.addEventListener('input', (event) => {
    const element = event.target as HTMLElement;
    const field = fields.get(element);
    if (!field) return;
    const typed = readText(element);
    if (typed === field.value) return;
    if (canType() && field.write(typed)) field.value = typed;
    else {
      // Refused, for example past the field's length limit: put the words back with the caret after them.
      element.textContent = field.value;
      doc.getSelection?.()?.selectAllChildren(element);
      doc.getSelection?.()?.collapseToEnd();
    }
  });
  doc.addEventListener('keydown', (event) => {
    const { key, isComposing, target } = event as KeyboardEvent;
    const element = target as HTMLElement;
    const field = fields.get(element);
    if (field) {
      if (key === 'Escape' || (key === 'Enter' && !field.multiline && !isComposing)) {
        event.preventDefault();
        element.blur?.();
      }
    } else if ((key === 'Enter' || key === ' ') && mixed.has(element)) {
      event.preventDefault();
      open(element);
    }
  });
  doc.addEventListener('click', (event) => {
    const element = (event.target as Element).closest?.(`[contenteditable],[${runMarker}]`);
    if (element?.hasAttribute(runMarker)) open(element, (event as MouseEvent).clientX, (event as MouseEvent).clientY);
  });
  return true;
}
