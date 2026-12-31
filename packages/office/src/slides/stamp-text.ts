import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { clean } from './static-html.js';
import { boxStampAttribute, textStampAttribute } from './typed-text.js';

type Parent = DefaultTreeAdapterTypes.ParentNode;
type Child = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;
type Text = DefaultTreeAdapterTypes.TextNode;

/** HTML whitespace only: a non-breaking space is something the author typed. */
const ink = /[^\t\n\f\r ]/u;
const unseen: ReadonlySet<string> = new Set(['style', 'title', 'desc']);
const isText = (node: Child | undefined): node is Text => node?.nodeName === '#text';

/** A tag, end tag or comment, which the parser may have skipped while joining the words around it. */
const markup = /<[!/?a-z]/iu;

/** Whether the source between the offsets is this text and nothing else, so replacing it cannot remove markup. */
function holdsOnly(slice: string, value: string) {
  if (markup.test(slice)) return false;
  const [only, ...rest] = parseFragment(slice).childNodes;
  return !rest.length && isText(only) && only.value === value;
}

/**
 * The stamp for an element's own text, or `''` when any of it cannot be written back safely: text the parser
 * moved together or gave no place in the source. Offsets are UTF-16 code units, as JavaScript slices them.
 */
function textRuns({ tagName, childNodes }: Element, source: string) {
  if (unseen.has(tagName)) return '';
  const runs: string[] = [];
  for (const [index, node] of childNodes.entries()) {
    if (!isText(node) || !ink.test(node.value)) continue;
    const at = node.sourceCodeLocation;
    if (!at || isText(childNodes[index - 1]) || isText(childNodes[index + 1])
      || !holdsOnly(source.slice(at.startOffset, at.endOffset), node.value)) return '';
    runs.push(`${at.startOffset}:${at.endOffset}`);
  }
  return runs.join(' ');
}

const svg = 'http://www.w3.org/2000/svg';

/** Where the element's start tag sits, or `''` for one the parser added. A drawing moves as a whole, not by its parts. */
function startTag({ tagName, namespaceURI, sourceCodeLocation }: Element) {
  if (namespaceURI === svg && tagName !== 'svg') return '';
  const tag = sourceCodeLocation?.startTag;
  return tag ? `${tag.startOffset}:${tag.endOffset}` : '';
}

type Marks = { source?: string; boxes?: boolean };

function stamp(node: Element, { source, boxes }: Marks) {
  if (source === undefined) return;
  const runs = textRuns(node, source);
  if (runs) node.attrs.push({ name: textStampAttribute, value: runs });
  const tag = boxes ? startTag(node) : '';
  if (tag) node.attrs.push({ name: boxStampAttribute, value: tag });
}

/** Drops any editor attributes the source brought with it, then adds our own when `source` is given. */
function restamp(parent: Parent, marks: Marks = {}) {
  for (const node of parent.childNodes) {
    if (!('tagName' in node)) continue;
    node.attrs = node.attrs.filter(({ name }) => !name.startsWith('data-jini-'));
    stamp(node, marks);
    restamp(node, marks);
  }
}

/**
 * A slide's HTML, sanitized, with each element's text marked by its offsets in `source`.
 * With `boxes`, each element's start tag is marked too.
 */
export function editableSlideHtml(source: string, { boxes = false }: { boxes?: boolean } = {}) {
  const fragment = parseFragment(source, { sourceCodeLocationInfo: true });
  clean(fragment);
  restamp(fragment, { source, boxes });
  return serialize(fragment).trim();
}

/** Header and footer HTML that cannot pass itself off as editable slide text. */
export function unstampedHtml(source: string) {
  const fragment = parseFragment(source);
  restamp(fragment);
  return serialize(fragment);
}
