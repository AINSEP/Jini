import { defaultTreeAdapter as tree, html, parseFragment, type DefaultTreeAdapterTypes, type ParserError } from 'parse5';
import type { CanvasSourceAnalyzer, CanvasSourceAttribute, CanvasSourceNode, CanvasSourceProblem } from '../../ports.js';

type Element = DefaultTreeAdapterTypes.Element;
type Child = DefaultTreeAdapterTypes.ChildNode;
type Text = DefaultTreeAdapterTypes.TextNode;

const rawTags = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext', 'textarea', 'title']);
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function offsets({ startOffset, endOffset }: { startOffset: number; endOffset: number }) {
  return { start: startOffset, end: endOffset };
}

function sourceAttribute(element: Element, { name, value, namespace, prefix }: Element['attrs'][number]): CanvasSourceAttribute {
  // Foreign attributes can be adjusted by the parser while the location key retains the source spelling.
  const key = prefix ? `${prefix}:${name}` : name.toLowerCase();
  const location = element.sourceCodeLocation?.startTag?.attrs?.[key];
  return { name, value, ...(namespace && { namespace }), ...(prefix && { prefix }), ...(location && { range: offsets(location) }) };
}

function children(element: Element): readonly Child[] {
  // parse5 stores template contents in a separate fragment with no HTML element parent.
  return 'content' in element ? tree.getChildNodes(tree.getTemplateContent(element as DefaultTreeAdapterTypes.Template)) : element.childNodes;
}

interface Entry {
  readonly element: Element;
  readonly parent: number | null;
  readonly siblingsOverlap: boolean;
}

function overlaps(first: Element | undefined, second: Element | undefined): boolean {
  const a = first?.sourceCodeLocation;
  const b = second?.sourceCodeLocation;
  return Boolean(a && b && a.endOffset > b.startOffset);
}

function queueChildren(stack: Entry[], nodes: readonly Child[], parent: number | null): void {
  const elements = nodes.filter(tree.isElementNode);
  for (const [index, element] of elements.entries()) {
    // Foster parenting can place a node before a table whose source span still contains it.
    stack.push({ element, parent, siblingsOverlap: overlaps(elements[index - 1], element) || overlaps(element, elements[index + 1]) });
  }
}

function parsedEntries(fragment: DefaultTreeAdapterTypes.DocumentFragment): readonly Entry[] {
  const stack: Entry[] = [];
  const entries: Entry[] = [];
  queueChildren(stack, fragment.childNodes, null);
  stack.reverse();
  for (let entry = stack.pop(); entry; entry = stack.pop()) {
    const next: Entry[] = [];
    queueChildren(next, children(entry.element), entries.length);
    // Use an explicit stack so deeply nested markup cannot exhaust the JS call stack.
    for (const child of next.reverse()) stack.push(child);
    entries.push(entry);
  }
  return entries;
}

function openingCounts(entries: readonly Entry[]): ReadonlyMap<number, number> {
  const counts = new Map<number, number>();
  for (const { element } of entries) {
    const start = element.sourceCodeLocation?.startTag?.startOffset;
    // The adoption agency algorithm can clone one authored opening into several tree nodes.
    if (start !== undefined) counts.set(start, (counts.get(start) ?? 0) + 1);
  }
  return counts;
}

function firstAtOrAfter(sorted: readonly number[], offset: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    // Skip reports before this node without scanning every earlier parser diagnostic.
    if (sorted[mid]! < offset) low = mid + 1;
    else high = mid;
  }
  return sorted[low] ?? Infinity;
}

function outsideParent(element: Element, parent: Element | undefined): boolean {
  const source = element.sourceCodeLocation;
  const enclosing = parent?.sourceCodeLocation;
  // Implied wrappers have no authored bounds, so their explicit children keep their own locations.
  if (!source || !enclosing?.startTag) return false;
  return source.startOffset < enclosing.startTag.endOffset || source.endOffset > (enclosing.endTag?.startOffset ?? enclosing.endOffset);
}

function isRecovered(
  { element, parent, siblingsOverlap }: Entry,
  entries: readonly Entry[],
  counts: ReadonlyMap<number, number>,
  errors: readonly number[],
  standalone: boolean,
): boolean {
  const source = element.sourceCodeLocation;
  const opening = source?.startTag;
  // A missing source boundary, cloned opening, or a diagnostic inside the element prevents edits.
  return !source || !opening || (!source.endTag && !standalone) || siblingsOverlap
    || counts.get(opening.startOffset) !== 1 || outsideParent(element, entries[parent ?? -1]?.element)
    || firstAtOrAfter(errors, opening.startOffset) < source.endOffset;
}

function sourceHandle(attributes: readonly CanvasSourceAttribute[]): string | undefined {
  return attributes.find(attribute => attribute.name === 'data-agent-element' && !attribute.namespace)?.value;
}

function writableContainer({ namespace, tag, raw, recovered }: Pick<CanvasSourceNode, 'namespace' | 'tag' | 'raw' | 'recovered'>): boolean {
  // Template children live in an inert fragment, and foreign content has different insertion rules.
  return namespace === html.NS.HTML && tag !== 'template' && !raw && !recovered;
}

function project(
  entry: Entry,
  entries: readonly Entry[],
  counts: ReadonlyMap<number, number>,
  errors: readonly number[],
): CanvasSourceNode {
  const { element, parent } = entry;
  const { tagName: tag, namespaceURI: namespace, sourceCodeLocation: source } = element;
  const opening = source?.startTag;
  const closing = source?.endTag;
  const ordinaryHtml = namespace === html.NS.HTML;
  const raw = ordinaryHtml && rawTags.has(tag);
  const standalone = ordinaryHtml ? voidTags.has(tag) : source?.endOffset === opening?.endOffset;
  const recovered = isRecovered(entry, entries, counts, errors, standalone);
  const attributes = element.attrs.map(attribute => sourceAttribute(element, attribute));
  const handle = sourceHandle(attributes);
  const directText = children(element).filter((node): node is Text => tree.isTextNode(node)).map(node => node.value).join('');
  return {
    parent, namespace, tag, attributes, directText, recovered, raw,
    ...(handle !== undefined && { handle }),
    ...(opening && { opening: offsets(opening) }),
    ...contentRanges({ opening, closing, standalone, writable: writableContainer({ namespace, tag, raw, recovered }) }),
  };
}

function contentRanges({ opening, closing, standalone, writable }: {
  opening: NonNullable<Element['sourceCodeLocation']>['startTag'];
  closing: NonNullable<Element['sourceCodeLocation']>['endTag'];
  standalone: boolean;
  writable: boolean;
}): Pick<CanvasSourceNode, 'inner' | 'outer'> {
  // An implicit close has no explicit outer endpoint and cannot delimit inner content.
  if (!opening) return {};
  if (!closing) return standalone ? { outer: offsets(opening) } : {};
  const outer = { start: opening.startOffset, end: closing.endOffset };
  return writable ? { outer, inner: { start: opening.endOffset, end: closing.startOffset } } : { outer };
}

function parseProblem(error: ParserError): CanvasSourceProblem {
  return { code: `canvas.source.${error.code}`, message: `HTML parser reported ${error.code}.`, range: offsets(error) };
}

/** Analyze an HTML fragment without a DOM. Offsets remain inspection data. */
export function createSourceAnalysis(): CanvasSourceAnalyzer {
  return ({ html: source, contextTag }) => {
    const problems: CanvasSourceProblem[] = [];
    const errors: number[] = [];
    const context = tree.createElement(contextTag?.toLowerCase() ?? 'div', html.NS.HTML, []);
    const fragment = parseFragment(context, source, {
      sourceCodeLocationInfo: true,
      onParseError(error) {
        errors.push(error.startOffset);
        problems.push(parseProblem(error));
      },
    });
    const entries = parsedEntries(fragment);
    const counts = openingCounts(entries);
    errors.sort((a, b) => a - b);
    const nodes = entries.map(entry => project(entry, entries, counts, errors));
    for (const node of nodes) {
      // Implied closes and reparenting can occur without a parse error callback.
      if (node.recovered) problems.push({
        code: 'canvas.source.recovered',
        message: 'HTML parser recovered an element without reliable source boundaries.',
        ...(node.opening && { range: node.opening }),
      });
    }
    return { nodes, problems };
  };
}
