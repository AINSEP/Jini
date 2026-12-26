import { defaultTreeAdapter as tree, html, parseFragment, type DefaultTreeAdapterTypes, type ParserError } from 'parse5';
import type { CanvasSourceAnalyzer, CanvasSourceAttribute, CanvasSourceNode, CanvasSourceProblem } from '../../ports.js';

type Element = DefaultTreeAdapterTypes.Element;
type Child = DefaultTreeAdapterTypes.ChildNode;
type Text = DefaultTreeAdapterTypes.TextNode;

const rawTags: ReadonlySet<string> = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext', 'textarea', 'title']);
const voidTags: ReadonlySet<string> = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function offsets({ startOffset, endOffset }: { startOffset: number; endOffset: number }) {
  return { start: startOffset, end: endOffset };
}

function sourceAttribute(element: Element, { name, value, namespace, prefix }: Element['attrs'][number]): CanvasSourceAttribute {
  // Foreign attributes can be adjusted by the parser while the location key retains the source spelling.
  const key = prefix ? `${prefix}:${name}` : name.toLowerCase();
  const location = element.sourceCodeLocation?.attrs?.[key];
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

function overlaps(first: Child | undefined, second: Child | undefined): boolean {
  const a = first?.sourceCodeLocation;
  const b = second?.sourceCodeLocation;
  return Boolean(a && b && a.endOffset > b.startOffset);
}

function queueChildren(stack: Entry[], nodes: readonly Child[], parent: number | null): void {
  // Push in reverse tree order so the stack emits parents before their children, without recursion.
  for (let index = nodes.length - 1; index >= 0; index--) {
    const element = nodes[index]!;
    if (!tree.isElementNode(element)) continue;
    // Foster parenting can move markup or a merged text node outside the table that contains its source.
    const siblingsOverlap = overlaps(nodes[index - 1], element) || overlaps(element, nodes[index + 1]);
    stack.push({ element, parent, siblingsOverlap });
  }
}

function parsedEntries(fragment: DefaultTreeAdapterTypes.DocumentFragment): readonly Entry[] {
  const stack: Entry[] = [];
  const entries: Entry[] = [];
  queueChildren(stack, fragment.childNodes, null);
  for (let entry = stack.pop(); entry; entry = stack.pop()) {
    queueChildren(stack, children(entry.element), entries.length);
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
  // Implied boundaries and cloned openings cannot independently delimit the element.
  if (!source?.startTag) return true;
  const opening = source.startTag;
  const unclosed = !source.endTag && !standalone;
  const cloned = counts.get(opening.startOffset) !== 1;
  const moved = siblingsOverlap || outsideParent(element, entries[parent ?? -1]?.element);
  const hasError = firstAtOrAfter(errors, opening.startOffset) < source.endOffset;
  return unclosed || cloned || moved || hasError;
}

function sourceHandle(attributes: readonly CanvasSourceAttribute[]): string | undefined {
  return attributes.find(attribute => attribute.name === 'data-agent-element' && !attribute.namespace)?.value;
}

function writableContainer({ namespace, tag, raw, recovered }: Pick<CanvasSourceNode, 'namespace' | 'tag' | 'raw' | 'recovered'>): boolean {
  // Template children live in an inert fragment, and foreign content has different insertion rules.
  return namespace === html.NS.HTML && tag !== 'template' && !raw && !recovered;
}

function isStandalone(element: Element, source: string): boolean {
  if (element.namespaceURI === html.NS.HTML) return voidTags.has(element.tagName);
  const location = element.sourceCodeLocation?.startTag;
  // In foreign markup a slash inside an unquoted attribute value does not close the tag.
  if (!location || source.slice(location.endOffset - 2, location.endOffset) !== '/>') return false;
  return !Object.values(element.sourceCodeLocation?.attrs ?? {}).some(
    attribute => attribute.endOffset > location.endOffset - 2,
  );
}

function project(
  entry: Entry,
  entries: readonly Entry[],
  counts: ReadonlyMap<number, number>,
  errors: readonly number[],
  input: string,
): CanvasSourceNode {
  const { element, parent } = entry;
  const { tagName: tag, namespaceURI: namespace, sourceCodeLocation: source } = element;
  const opening = source?.startTag;
  const closing = source?.endTag;
  const ordinaryHtml = namespace === html.NS.HTML;
  const raw = ordinaryHtml && rawTags.has(tag);
  const standalone = isStandalone(element, input);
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
    const nodes = entries.map(entry => project(entry, entries, counts, errors, source));
    for (const node of nodes) {
      // Implied closes and reparenting can occur without a parse error callback.
      if (node.recovered) problems.push({
        code: 'canvas.source.recovered',
        message: 'HTML parser recovered an element without reliable source boundaries.',
        ...(node.opening && { range: node.opening }),
      });
    }
    // TODO(job 03): enforce slot-specific rejection of unmatched or discarded source tokens.
    return { nodes, problems };
  };
}

export { parse5SourceRanges } from './source-ranges.js';

function attributeOffset(source: string, { opening, attributes }: CanvasSourceNode): number {
  const end = opening!.end - 1;
  // A slash consumed by an unquoted attribute is part of its value, not the tag delimiter.
  const slash = end - 1;
  const selfClosing = source[slash] === '/' && !attributes.some(attribute => (attribute.range?.end ?? 0) > slash);
  return selfClosing ? slash : end;
}

/** Add unique handles to explicit, safely bounded elements while preserving existing markup. */
export function assignElementHandles({ html: source }: { readonly html: string }): string {
  const { nodes } = createSourceAnalysis()({ html: source });
  const used = new Set(nodes.map(node => node.handle));
  const candidates = nodes.filter(node => node.opening && node.handle === undefined && !node.recovered && !node.raw);
  candidates.sort((a, b) => a.opening!.start - b.opening!.start);
  let sequence = 0;
  let previous = 0;
  const result: string[] = [];
  for (const node of candidates) {
    let handle: string;
    do {
      sequence++;
      handle = 'element-' + sequence;
    } while (used.has(handle));
    const at = attributeOffset(source, node);
    result.push(source.slice(previous, at), ' data-agent-element="' + handle + '"');
    previous = at;
  }
  return result.join('') + source.slice(previous);
}
