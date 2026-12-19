import type { CanvasComponent, CanvasComponentPropertyType } from '../contracts.js';
import type { CanvasHtmlPort, CanvasSourceAnalyzer, CanvasSourceNode, CanvasSourceRange } from '../ports.js';
import { diagnosticLabel, rejectInput } from './input.js';
import { escapeText } from './screen.js';

const htmlNamespace = 'http://www.w3.org/1999/xhtml';

interface Slot {
  name: string;
  type: CanvasComponentPropertyType;
  node: CanvasSourceNode;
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
  if (type === 'text' && !node.inner) rejectInput('canvas.component.text-property-void', 'The text property "' + label + '" needs a non-void element with inner content.');
  return { name, type, node, opening };
}

function componentSlots({ source, properties, analyze, contextTag }: {
  source: string; properties: CanvasComponent['properties']; analyze: CanvasSourceAnalyzer; contextTag?: string;
}): readonly Slot[] {
  const { nodes, problems } = analyze({ html: source, ...(contextTag && { contextTag }) });
  const error = problems.find(row => row.code !== 'canvas.source.recovered');
  if (error) rejectSyntax(error.code, source, error.range?.start ?? 0);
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
  const unused = Object.keys(properties ?? {}).find(name => !slots.has(name));
  if (unused) rejectInput('canvas.component.unused-property', 'The component declares the property "' + diagnosticLabel(unused) + '" but its HTML has no matching data-prop element.');
  return [...slots.values()];
}

export function validateComponent(definition: CanvasComponent, port: CanvasHtmlPort): void {
  if (definition.html !== undefined) {
    componentSlots({ source: definition.html, properties: definition.properties, analyze: requireAnalysis(port) });
    return;
  }
  if (definition.properties !== undefined) rejectInput('canvas.component.properties-without-html', 'A component declares properties only when it has HTML.');
}

interface Edit extends CanvasSourceRange {
  html: string;
}

function beforeDelimiter(source: string, slot: Slot): number {
  const bracket = slot.opening.end - 1;
  const slash = bracket - 1;
  // An unquoted value may end in slash without having a self-closing delimiter.
  const slashIsValue = slot.node.attributes.some(row => (row.range?.end ?? 0) > slash);
  const end = source[slash] === '/' && !slashIsValue ? slash : bracket;
  return slot.opening.start + source.slice(slot.opening.start, end).replace(/[\t\n\f\r ]+$/u, '').length;
}

function visibilityEdit(source: string, slot: Slot, visible: boolean): Edit | undefined {
  const hidden = attribute(slot.node, 'hidden');
  const range = hidden?.range;
  // A decoded attribute alone cannot authorize deleting bytes.
  if (hidden && !range) rejectInput('canvas.port.invalid', 'CanvasHtmlPort.analyze returned invalid hidden attribute offsets.');
  if (visible && range) {
    let start = range.start;
    while (start > slot.opening.start && /[\t\n\f\r ]/u.test(source[start - 1]!)) start--;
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

export function renderComponentHtml({ source, properties, props, analyze, contextTag }: {
  source: string; properties: CanvasComponent['properties']; props: Readonly<Record<string, string | boolean>> | undefined;
  analyze: CanvasSourceAnalyzer; contextTag: string;
}): string {
  const edits: Edit[] = [];
  for (const slot of componentSlots({ source, properties, analyze, contextTag })) {
    const value = props && Object.hasOwn(props, slot.name) ? props[slot.name] : undefined;
    // Stored instances with no applicable value keep their authored slot defaults.
    if (slot.type === 'text' && typeof value === 'string' && slot.node.inner) {
      edits.push({ ...slot.node.inner, html: escapeText(value) });
    } else if (slot.type === 'boolean' && typeof value === 'boolean') {
      const edit = visibilityEdit(source, slot, value);
      if (edit) edits.push(edit);
    }
  }
  return applyEdits(source, edits);
}
