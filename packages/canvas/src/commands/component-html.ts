import type { CanvasComponent, CanvasComponentPropertyType } from '../contracts.js';
import type { CanvasHtmlPort, CanvasSourceAnalyzer, CanvasSourceNode, CanvasSourceRange } from '../ports.js';
import { diagnosticLabel, rejectInput } from './input.js';
import { escapeText } from './screen.js';
import type { SwapContent } from './swap.js';

const htmlNamespace = 'http://www.w3.org/1999/xhtml';

/** One `data-prop` element located in a definition's authored HTML. */
interface Slot {
  name: string;
  type: CanvasComponentPropertyType;
  node: CanvasSourceNode;
  /** Offsets of the whole opening tag, including its attributes. */
  opening: CanvasSourceRange;
}

export function requireAnalysis(port: CanvasHtmlPort): CanvasSourceAnalyzer {
  // Legacy text edits only need the scan, but rich writes need explicit parser boundaries.
  if (!port.analyze) rejectInput('canvas.port.missing', 'Bind CanvasHtmlPort.analyze to use HTML component writes.');
  return port.analyze;
}

function attribute(node: CanvasSourceNode, name: string) {
  return node.attributes.find(row => row.name === name && !row.namespace);
}

function blocked(node: CanvasSourceNode): boolean {
  return node.recovered || node.raw || node.namespace !== htmlNamespace || node.tag === 'template';
}

function rejectSyntax(code: string, source: string, offset: number): never {
  // The duplicate-attribute diagnostic points to the end of the second attribute name.
  if (code === 'canvas.source.duplicate-attribute' && /\sdata-prop$/iu.test(source.slice(0, offset))) {
    rejectInput('canvas.component.duplicate-property-attribute', 'A component element declares data-prop more than once.');
  }
  rejectInput('canvas.component.context', 'Component HTML has invalid source syntax (' + diagnosticLabel(code) + ').');
}

// Offsets of the element's inner content; the end is resolved when its closing tag is reached.
// The analyzer supplies that boundary for explicit HTML containers.
function slotOpening(node: CanvasSourceNode, parent: CanvasSourceNode | undefined, label: string): CanvasSourceRange {
  // Keep the existing explicit-close diagnostics for missing or implicitly closed slot elements.
  if (!node.outer && node.recovered && !node.raw) {
    if (parent?.inner) rejectInput('canvas.component.misnested-property', 'A component property element is not closed inside the element that opened it.');
    rejectInput('canvas.component.unclosed-property', 'The component property "' + label + '" needs an explicit closing tag.');
  }
  if (!node.opening || !node.outer || blocked(node)) {
    rejectInput('canvas.component.context', 'Slot "' + label + '" needs a safe HTML element with explicit source boundaries.');
  }
  return node.opening;
}

interface Ancestry {
  slot: boolean;
  blocked: boolean;
}

function makeSlot({ node, parent, name, properties, ancestry }: {
  node: CanvasSourceNode; parent: CanvasSourceNode | undefined; name: string;
  properties: CanvasComponent['properties']; ancestry: Ancestry;
}): Slot {
  if (!name) rejectInput('canvas.component.empty-property', 'A component data-prop element needs a property name.');
  const label = diagnosticLabel(name);
  const type = properties && Object.hasOwn(properties, name) ? properties[name] : undefined;
  if (!type) rejectInput('canvas.component.undeclared-property', 'The component HTML uses the property "' + label + '" without declaring its type.');
  if (ancestry.slot) rejectInput('canvas.component.nested-property', 'The component property "' + label + '" cannot sit inside another property element.');
  const opening = slotOpening(node, parent, label);
  if (ancestry.blocked) rejectInput('canvas.component.context', 'Slot "' + label + '" needs a safe HTML parent context.');
  assertSlotContentRange(type, node, label);
  return { name, type, node, opening };
}

function assertSlotContentRange(type: CanvasComponentPropertyType, node: CanvasSourceNode, label: string): void {
  // Boolean visibility only edits the opening tag, which is safe even on a void element.
  if (node.inner || type === 'boolean') return;
  if (type === 'text') rejectInput('canvas.component.text-property-void', 'The text property "' + label + '" needs a non-void element with inner content.');
  rejectInput('canvas.component.context', 'Swap slot "' + label + '" needs a non-void element with inner content.');
}

function checkSyntax(source: string, problems: ReturnType<CanvasSourceAnalyzer>['problems']): void {
  // A bare less-than in text is content, not a tag: only a name, close slash, or declaration starts one.
  // The tokenizer emits a literal '<' for this diagnostic. Preserve it in adjacent text.
  const error = problems.find(row => row.code !== 'canvas.source.recovered' && row.code !== 'canvas.source.invalid-first-character-of-tag-name');
  if (error) rejectSyntax(error.code, source, error.range?.start ?? 0);
}

// Keep non-tag markup out of slot recognition without losing source offsets.
function collectSlots(nodes: readonly CanvasSourceNode[], properties: CanvasComponent['properties']): ReadonlyMap<string, Slot> {
  const slots = new Map<string, Slot>();
  const ancestors: Ancestry[] = [];
  for (const node of nodes) {
    const parent = node.parent ?? -1;
    const ancestry = ancestors[parent] ?? { slot: false, blocked: false };
    const name = attribute(node, 'data-prop')?.value;
    ancestors.push({ slot: ancestry.slot || name !== undefined, blocked: ancestry.blocked || blocked(node) });
    if (name === undefined) continue;
    const slot = makeSlot({ node, parent: nodes[parent], name, properties, ancestry });
    if (slots.has(name)) rejectInput('canvas.component.duplicate-property', 'The component HTML repeats the property "' + diagnosticLabel(name) + '".');
    slots.set(name, slot);
  }
  return slots;
}

function coveredTags(source: string, nodes: readonly CanvasSourceNode[]): CanvasSourceRange[] {
  const covered: CanvasSourceRange[] = [];
  for (const node of nodes) {
    // Raw and RCDATA content can contain literal end-tag lookalikes.
    if (node.raw && node.outer) {
      covered.push(node.outer);
      continue;
    }
    if (node.opening) covered.push(node.opening);
    if (node.outer && node.opening && node.outer.end > node.opening.end) {
      const start = node.inner?.end ?? source.lastIndexOf('</', node.outer.end - 1);
      covered.push({ start, end: node.outer.end });
    }
  }
  return covered.sort((left, right) => left.start - right.start);
}

function checkDiscardedEndTags(source: string, nodes: readonly CanvasSourceNode[]): void {
  // The parser omits ignored end tags from its tree. Inspect only source gaps outside
  // parser-located tags and raw text, skipping comments that passed the syntax check.
  const unclaimed = /<!--[\s\S]*?-->|<\/[a-zA-Z]/gu;
  let end = 0;
  for (const range of [...coveredTags(source, nodes), { start: source.length, end: source.length }]) {
    const gap = source.slice(end, range.start);
    if ([...gap.matchAll(unclaimed)].some(match => match[0].startsWith('</'))) {
      rejectInput('canvas.component.context', 'Component HTML contains an unmatched closing tag.');
    }
    end = Math.max(end, range.end);
  }
}

/** Locates and validates every `data-prop` slot in a definition's HTML. */
function componentSlots({ source, properties, analyze, contextTag }: {
  source: string; properties: CanvasComponent['properties']; analyze: CanvasSourceAnalyzer; contextTag?: string;
}): { slots: readonly Slot[]; nodes: readonly CanvasSourceNode[] } {
  // Skips comments, declarations and raw text while respecting quoted attribute values.
  const { nodes, problems } = analyze({ html: source, ...(contextTag && { contextTag }) });
  checkSyntax(source, problems);
  const slots = collectSlots(nodes, properties);
  // An authored element with an inferred end cannot safely delimit a reusable fragment.
  if (nodes.some(node => node.opening && !node.outer)) {
    rejectInput('canvas.component.context', 'Component HTML contains an element without an explicit closing boundary.');
  }
  const unused = Object.keys(properties ?? {}).find(name => !slots.has(name));
  if (unused) rejectInput('canvas.component.unused-property', 'The component declares the property "' + diagnosticLabel(unused) + '" but its HTML has no matching data-prop element.');
  checkDiscardedEndTags(source, nodes);
  return { slots: [...slots.values()], nodes };
}

/** Rejects a definition whose declared properties and HTML slots do not agree. */
export function validateComponent(definition: CanvasComponent, port: CanvasHtmlPort): readonly CanvasSourceNode[] {
  if (definition.html !== undefined) {
    return componentSlots({ source: definition.html, properties: definition.properties, analyze: requireAnalysis(port) }).nodes;
  }
  if (definition.properties !== undefined) rejectInput('canvas.component.properties-without-html', 'A component declares properties only when it has HTML.');
  return [];
}

interface Edit extends CanvasSourceRange {
  html: string;
  swap?: { slot: Slot; openings: readonly number[] };
}

// Find the tag boundary without treating a quoted greater-than sign as markup.
function beforeDelimiter(source: string, slot: Slot): number {
  const bracket = slot.opening.end - 1;
  const slash = bracket - 1;
  // An unquoted value may end in slash without having a self-closing delimiter.
  const slashIsValue = slot.node.attributes.some(row => (row.range?.end ?? 0) > slash);
  const end = source[slash] === '/' && !slashIsValue ? slash : bracket;
  return beforeWhitespace(source, end, slot.opening.start);
}

function beforeWhitespace(source: string, end: number, bound: number): number {
  // Match only HTML whitespace. Non-ASCII spaces can be part of an unquoted value.
  while (end > bound && /[\t\n\f\r ]/u.test(source[end - 1]!)) end--;
  return end;
}

function visibilityEdit(source: string, slot: Slot, visible: boolean): Edit | undefined {
  const hidden = attribute(slot.node, 'hidden');
  const range = hidden?.range;
  // A decoded attribute alone cannot authorize deleting bytes.
  if (hidden && !range) rejectInput('canvas.port.invalid', 'CanvasHtmlPort.analyze returned invalid hidden attribute offsets.');
  if (visible && range) {
    // Keep a separator before a slash so it cannot become part of a neighboring unquoted value.
    const start = source[range.end] === '/' ? range.start : beforeWhitespace(source, range.start, slot.opening.start);
    return { start, end: range.end, html: '' };
  }
  if (visible || hidden) return undefined;
  const start = beforeDelimiter(source, slot);
  return { start, end: start, html: ' hidden' };
}

function applyEdits(source: string, edits: Edit[]): string {
  const chunks: string[] = [];
  let end = source.length;
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    // Host-supplied offset ranges must be bounded and disjoint.
    if (!Number.isSafeInteger(edit.start) || !Number.isSafeInteger(edit.end) || edit.start < 0 || edit.start > edit.end || edit.end > end) {
      rejectInput('canvas.port.invalid', 'CanvasHtmlPort.analyze returned invalid component slot edit offsets.');
    }
    chunks.push(source.slice(edit.end, end), edit.html);
    end = edit.start;
  }
  return source.slice(0, end) + chunks.reverse().join('');
}

function slotEdit(source: string, slot: Slot, value: string | boolean | undefined, swap: SwapRenderer): Edit | undefined {
  // Resolve only explicitly assigned IDs. An absent assignment keeps the authored markup.
  if (slot.type === 'swap' && typeof value === 'string') {
    const { html, openings } = swap(slot.name, value);
    return { ...slot.node.inner!, html, swap: { slot, openings } };
  }
  // Stored instances with no applicable value keep their authored slot defaults.
  if (slot.type === 'text' && typeof value === 'string' && slot.node.inner) {
    return { ...slot.node.inner, html: escapeText(value) };
  }
  if (slot.type === 'boolean' && typeof value === 'boolean') return visibilityEdit(source, slot, value);
  return undefined;
}

type SwapRenderer = (name: string, targetId: string) => SwapContent;

function swapRanges(edits: readonly Edit[]) {
  let delta = 0;
  const ranges = new Map<number, CanvasSourceRange>();
  const openings = new Set<number>();
  for (const edit of [...edits].sort((left, right) => left.start - right.start)) {
    // Other edits can shift the slot and its closing boundary.
    if (edit.swap) {
      const start = edit.start + delta;
      ranges.set(edit.swap.slot.opening.start + delta, { start, end: start + edit.html.length });
      for (const offset of edit.swap.openings) openings.add(start + offset);
    }
    delta += edit.html.length - (edit.end - edit.start);
  }
  return { ranges, openings };
}

function assertSwapContext(nodes: readonly CanvasSourceNode[], { ranges, openings }: ReturnType<typeof swapRanges>, handle: string): void {
  const owners: (CanvasSourceRange | undefined)[] = [];
  const found = new Set<CanvasSourceRange>();
  const spans = [...ranges.values()];
  for (const node of nodes) {
    const offset = node.opening?.start ?? -1;
    const range = ranges.get(offset);
    const parent = owners[node.parent ?? -1];
    owners.push(range ?? parent);
    // Parser recovery can move an authored child outside its slot or close the slot early.
    if (range) {
      assertSwapBoundary(node.inner, range, handle);
      found.add(range);
    }
    assertSwapAncestry({ offset, parent, spans, handle });
    openings.delete(offset);
  }
  // Some insertion modes discard a slot or a target element without moving any boundaries.
  if (found.size !== ranges.size || openings.size) swapContext(handle);
}

function assertSwapBoundary(actual: CanvasSourceRange | undefined, expected: CanvasSourceRange, handle: string): void {
  // A recovered slot may have consumed or released content beyond the intended edit.
  if (actual?.start !== expected.start || actual.end !== expected.end) swapContext(handle);
}

function assertSwapAncestry({ offset, parent, spans, handle }: {
  offset: number; parent: CanvasSourceRange | undefined; spans: readonly CanvasSourceRange[]; handle: string;
}): void {
  // An implied wrapper may have no authored opening offset. Check its authored descendants.
  if (offset < 0) return;
  const authored = spans.find(span => offset >= span.start && offset < span.end);
  if (authored !== parent) swapContext(handle);
}

function swapContext(handle: string): never {
  return rejectInput('canvas.component.context', `Slot content changes the parent structure of ${diagnosticLabel(handle)}.`);
}

/** Fills a definition's `data-prop` slots with one instance's values, leaving defaults in place. */
export function renderComponentHtml({ source, properties, props, analyze, contextTag, handle, swap }: {
  source: string; properties: CanvasComponent['properties']; props: Readonly<Record<string, string | boolean>> | undefined;
  analyze: CanvasSourceAnalyzer; contextTag: string; handle: string; swap: SwapRenderer;
}): string {
  const edits: Edit[] = [];
  for (const slot of componentSlots({ source, properties, analyze, contextTag }).slots) {
    const value = props && Object.hasOwn(props, slot.name) ? props[slot.name] : undefined;
    const edit = slotEdit(source, slot, value, swap);
    if (edit) edits.push(edit);
  }
  const rendered = applyEdits(source, edits);
  const swapped = swapRanges(edits);
  // Validate inserted markup in the same fragment context used by the linked screen.
  if (swapped.ranges.size) assertSwapContext(analyze({ html: rendered, contextTag }).nodes, swapped, handle);
  return rendered;
}
