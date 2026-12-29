import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { libraryRefs } from './slide-html.js';
import { clean } from './static-html.js';
import { textStampAttribute } from './typed-text.js';

type Parent = DefaultTreeAdapterTypes.ParentNode;
type Child = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;
type Text = DefaultTreeAdapterTypes.TextNode;

/** HTML whitespace only: a non-breaking space is something the author typed. */
const ink = /[^\t\n\f\r ]/u;
const unseen: ReadonlySet<string> = new Set(['style', 'title', 'desc']);
const isText = (node: Child | undefined): node is Text => node?.nodeName === '#text';

/** Whether the source between the offsets is this text and nothing else, so replacing it cannot remove markup. */
function holdsOnly(slice: string, value: string) {
  const [only, ...rest] = parseFragment(slice).childNodes;
  return !rest.length && isText(only) && only.value === value;
}

/**
 * The stamp for an element's own text, or `''` when any of it cannot be written back safely:
 * text split around removed markup, or a Library token the preview replaces with image data.
 */
function textRuns({ tagName, childNodes }: Element, source: string) {
  if (unseen.has(tagName)) return '';
  const runs: string[] = [];
  for (const [index, node] of childNodes.entries()) {
    if (!isText(node) || !ink.test(node.value)) continue;
    const at = node.sourceCodeLocation;
    if (!at || isText(childNodes[index - 1]) || isText(childNodes[index + 1]) || libraryRefs(node.value).size
      || !holdsOnly(source.slice(at.startOffset, at.endOffset), node.value)) return '';
    runs.push(`${at.startOffset}:${at.endOffset}:${node.value.length}`);
  }
  return runs.join(' ');
}

/** Drops any editor attributes the source brought with it, then adds our own when `source` is given. */
function restamp(parent: Parent, source?: string) {
  for (const node of parent.childNodes) {
    if (!('tagName' in node)) continue;
    node.attrs = node.attrs.filter(({ name }) => !name.startsWith('data-jini-'));
    const runs = source === undefined ? '' : textRuns(node, source);
    if (runs) node.attrs.push({ name: textStampAttribute, value: runs });
    restamp(node, source);
  }
}

/** A slide's HTML, sanitized, with each element's text marked by its offsets in `source`. */
export function editableSlideHtml(source: string) {
  const fragment = parseFragment(source, { sourceCodeLocationInfo: true });
  clean(fragment);
  restamp(fragment, source);
  return serialize(fragment).trim();
}

/** Header and footer HTML that cannot pass itself off as editable slide text. */
export function unstampedHtml(source: string) {
  const fragment = parseFragment(source);
  restamp(fragment);
  return serialize(fragment);
}
