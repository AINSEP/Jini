import type { CanvasComponent, CanvasInstance, CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { CanvasElement, CanvasHtmlPort, CanvasSourceNode, CanvasSourceRange } from '../ports.js';
import { renderComponentHtml, requireAnalysis, validateComponent } from './component-html.js';
import { diagnosticLabel, rejectInput } from './input.js';
import { assertComponentEdit, elementByHandle, elementsFor, escapeText, screenById } from './screen.js';

type ComponentMutation = { board: CanvasSnapshot; html: CanvasHtmlPort; definition: CanvasComponent };

function componentTarget({ element, nodes }: {
  element: CanvasElement; nodes: readonly CanvasSourceNode[];
}): { range: CanvasSourceRange; contextTag: string } {
  const range = element.inner;
  const matches = nodes.filter(node => node.opening?.start === element.start);
  const node = matches[0];
  // Only scan-supplied inner spans confirmed by the parser can authorize replacements.
  if (!range || matches.length !== 1 || !node || !matchesTarget(node, element, range)) {
    rejectInput('canvas.component.inner-range', 'The linked element has no safe inner source range for component HTML.');
  }
  return { range, contextTag: node.tag };
}

function matchesTarget(node: CanvasSourceNode, element: CanvasElement, range: CanvasSourceRange): boolean {
  return node.handle === element.handle && node.opening?.end === element.openEnd &&
    node.inner?.start === range.start && node.inner.end === range.end;
}

type ComponentEdit = { element: CanvasElement; range: CanvasSourceRange; fragment: string };

const screenLimit = 256 * 1024;
const operationLimit = 2 * 1024 * 1024;
const utf8 = new TextEncoder();

function expansionLimit(limit: number): never {
  return rejectInput('canvas.component.limit', `Expansion exceeds ${limit} bytes.`);
}

function renderEdit({ screen, definition, instance, element, nodes, analyze }: {
  screen: CanvasScreen; definition: CanvasComponent; instance: CanvasInstance; element: CanvasElement;
  nodes: readonly CanvasSourceNode[]; analyze: CanvasHtmlPort['analyze'];
}): ComponentEdit {
  if (definition.html === undefined) {
    // Keep the existing scan-only text edit and its diagnostics.
    const range = element.text;
    if (!range) rejectInput('canvas.handle.unsafe', `Only a safely bounded text leaf can be edited. Cannot safely edit the source range of ${diagnosticLabel(element.handle)}.`);
    return { element, range, fragment: escapeText(instance.override ?? definition.text) };
  }
  const { range, contextTag } = componentTarget({ element, nodes });
  const fragment = renderComponentHtml({
    source: definition.html, properties: definition.properties, props: instance.props, analyze: analyze!, contextTag,
  });
  return { element, range, fragment };
}

function contextChanged(handle: string): never {
  const label = diagnosticLabel(handle);
  return rejectInput('canvas.component.context', `Slot content changes the parent structure of ${label}.`);
}

function inside(range: CanvasSourceRange, offset: number): boolean {
  return offset >= range.start && offset < range.end;
}

function outsideTree(nodes: readonly CanvasSourceNode[], edits: readonly ComponentEdit[]) {
  const result: unknown[] = [];
  const parents: (number | null)[] = [];
  const owners: (ComponentEdit | undefined)[] = [];
  const roots = new Map(edits.map(edit => [edit.element.start, edit]));
  for (const node of nodes) {
    const opening = node.opening?.start;
    const owner = owners[node.parent ?? -1];
    owners.push(owner ?? (opening === undefined ? undefined : roots.get(opening)));
    const authoredInside = opening === undefined ? undefined : edits.find(edit => inside(edit.range, opening));
    // A browser may foster-parent a tag or pull authored siblings inside the edited root.
    if (opening !== undefined && authoredInside !== owner) {
      contextChanged((authoredInside || owner)!.element.handle);
    }
    // Only the root and the tree outside its inner span must remain identical.
    if (owner) {
      parents.push(null);
      continue;
    }
    const root = opening === undefined ? undefined : roots.get(opening);
    // The close must still be the original close, even when a stray end tag was discarded by fragment parsing.
    if (root && !matchesTarget(node, root.element, root.range)) {
      contextChanged(root.element.handle);
    }
    parents.push(result.length);
    result.push([parents[node.parent ?? -1] ?? null, node.namespace, node.tag, node.recovered, node.raw,
      node.attributes.map(({ name, value, namespace, prefix }) => [name, value, namespace, prefix]),
      root ? null : node.directText]);
  }
  return result;
}

function referencedHandles(board: CanvasSnapshot, screenId: string): string[] {
  return [...board.instances, ...board.hotspots].filter(row => row.screenId === screenId).map(row => row.handle);
}

function assertReferences(handles: ReadonlySet<string>, references: readonly string[]): void {
  const orphan = references.find(handle => !handles.has(handle));
  if (orphan !== undefined) rejectInput('canvas.component.referenced-handle', `The component HTML would remove the referenced element "${diagnosticLabel(orphan)}".`);
}

function checkRenderedHandles(nodes: readonly CanvasSourceNode[], edits: readonly ComponentEdit[]): Set<string> {
  const handles = new Set<string>();
  const outside = new Set(nodes.filter(node => !edits.some(edit => inside(edit.range, node.opening?.start ?? -1))).map(node => node.handle));
  for (const { handle } of nodes) {
    if (handle === undefined) continue;
    // A handle identifies one source element across the final screen.
    if (handles.has(handle)) {
      const label = diagnosticLabel(handle);
      // Preserve the collision diagnostic for a handle already present outside the slots.
      if (outside.has(handle)) rejectInput('canvas.component.handle-collision', `The component HTML reuses the element handle "${label}" that is already on this screen.`);
      rejectInput('canvas.component.duplicate-handle', `The component HTML repeats the element handle "${label}".`);
    }
    handles.add(handle);
  }
  return handles;
}

function spliceEdits(source: string, edits: ComponentEdit[]) {
  let end = 0;
  let offset = 0;
  const chunks: string[] = [];
  const shifted = edits.sort((left, right) => left.range.start - right.range.start).map(edit => {
    const { element, range, fragment } = edit;
    // Preflight against a single original screen. No replacement may consume another.
    if (range.start < end) contextChanged(element.handle);
    chunks.push(source.slice(end, range.start), fragment);
    const start = range.start + offset;
    const next = { ...edit, element: { ...element, start: element.start + offset, openEnd: element.openEnd + offset }, range: { start, end: start + fragment.length } };
    offset += fragment.length - (range.end - range.start);
    end = range.end;
    return next;
  });
  return { source: chunks.join('') + source.slice(end), shifted };
}

function renderScreen({ board, html, definition, screen, instances, budget }: ComponentMutation & {
  screen: CanvasScreen; instances: readonly CanvasInstance[]; budget: { bytes: number };
}): CanvasScreen {
  const analyze = definition.html === undefined ? undefined : requireAnalysis(html);
  const nodes = analyze?.({ html: screen.html }).nodes ?? [];
  const elements = elementsFor({ screen, html });
  const edits = instances.map(instance => {
    const element = elementByHandle({ screen, html, handle: instance.handle, elements });
    assertComponentEdit({ board, screen, elements, element, includeRoot: false, includeDescendants: true });
    return renderEdit({ screen, definition, instance, element, nodes, analyze });
  });
  const result = spliceEdits(screen.html, edits);
  // Keep unchanged screen snapshots by identity and exclude them from the expansion budget.
  if (result.source === screen.html) return screen;
  budget.bytes += checkExpansion(result.source, budget.bytes);
  // Text-only edits use an escaped, proven leaf range and cannot relocate markup.
  if (analyze) {
    const rendered = analyze({ html: result.source }).nodes;
    if (JSON.stringify(outsideTree(nodes, edits)) !== JSON.stringify(outsideTree(rendered, result.shifted))) {
      contextChanged(instances[0]!.handle);
    }
    assertReferences(checkRenderedHandles(rendered, result.shifted), referencedHandles(board, screen.id));
  }
  return { ...screen, html: result.source };
}

function checkExpansion(source: string, previous: number): number {
  const bytes = utf8.encode(source).length;
  if (bytes > screenLimit) expansionLimit(screenLimit);
  if (previous + bytes > operationLimit) expansionLimit(operationLimit);
  return bytes;
}

function materialize(required: ComponentMutation & { instances: readonly CanvasInstance[] }): CanvasSnapshot {
  const grouped = new Map<string, CanvasInstance[]>();
  for (const instance of required.instances) {
    const group = grouped.get(instance.screenId) ?? [];
    group.push(instance);
    grouped.set(instance.screenId, group);
  }
  const budget = { bytes: 0 };
  const replacements = new Map([...grouped].map(([screenId, instances]) => [
    screenId, renderScreen({ ...required, screen: screenById({ board: required.board, screenId }), instances, budget }),
  ]));
  return { ...required.board, screens: required.board.screens.map(screen => replacements.get(screen.id) ?? screen) };
}

/** Validates one instance's property values against its definition's declared types. */
function instanceProps({ definition, value }: {
  definition: CanvasComponent; value: unknown;
}): Readonly<Record<string, string | boolean>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) rejectInput('canvas.component.props-object', 'Expected a component property value object.');
  const entries = Object.entries(value as Readonly<Record<string, unknown>>);
  if (entries.length === 0) rejectInput('canvas.component.empty-props', 'Supply at least one component property value.');
  // Direct callers and stored snapshots also pass this boundary.
  if (entries.length > 64) rejectInput('canvas.input.field', 'props must contain 1–64 property values.');
  const properties = definition.properties ?? {};
  const checked = entries.map(([name, raw]) => {
    const type = Object.hasOwn(properties, name) ? properties[name] : undefined;
    if (!type) rejectInput('canvas.component.unknown-property', `The component "${diagnosticLabel(definition.id)}" does not declare the property "${diagnosticLabel(name)}".`);
    if (type === 'text') {
      if (typeof raw !== 'string' || raw.length > 16_000) rejectInput('canvas.component.property-value', `Expected bounded text for the component property "${diagnosticLabel(name)}".`);
      return [name, raw] as const;
    }
    if (typeof raw !== 'boolean') rejectInput('canvas.component.property-value', `Expected true or false for the component property "${diagnosticLabel(name)}".`);
    return [name, raw] as const;
  });
  // fromEntries defines own keys, so a property literally named __proto__ stays data.
  return Object.fromEntries(checked);
}

function withCheckedProps({ definition, instance }: { definition: CanvasComponent; instance: CanvasInstance }): CanvasInstance {
  // A text override would otherwise be silently ignored by rich rendering and upgrades.
  if (definition.html !== undefined && instance.override !== undefined) {
    rejectInput('canvas.component.override', `HTML component ${diagnosticLabel(definition.id)} cannot use a text override.`);
  }
  if (instance.props === undefined) return instance;
  return { ...instance, props: instanceProps({ definition, value: instance.props }) };
}

function validateDefinition({ definition, html }: { definition: CanvasComponent; html: CanvasHtmlPort }): void {
  const nodes = validateComponent(definition, html);
  // The scan still validates authored handle boundaries. Analysis detects duplicate parsed handles.
  checkRenderedHandles(nodes, []);
  if (definition.html !== undefined) html.elements({ html: definition.html });
}

export function defineComponent({ board, html, definition, instance }: ComponentMutation & { instance?: CanvasInstance | undefined }): CanvasSnapshot {
  if (board.components.some(row => row.id === definition.id)) rejectInput('canvas.component.exists', `A component with this identifier already exists: ${diagnosticLabel(definition.id)}.`);
  validateDefinition({ definition, html });
  const next = { ...board, components: [...board.components, definition] };
  if (!instance) return next;
  return linkComponent({ board: next, html, definition, instance });
}

function sameInstance(left: CanvasInstance, right: Pick<CanvasInstance, 'screenId' | 'handle'>): boolean {
  return left.screenId === right.screenId && left.handle === right.handle;
}

function linkComponent(required: ComponentMutation & { instance: CanvasInstance }): CanvasSnapshot {
  const { board, definition } = required;
  const instance = withCheckedProps({ definition, instance: required.instance });
  if (board.instances.some(row => sameInstance(row, instance))) rejectInput('canvas.component.exists', `The element already has a linked component: ${diagnosticLabel(instance.handle)}.`);
  return { ...materialize({ ...required, instances: [instance] }), instances: [...board.instances, instance] };
}

export function updateComponent({ board, html, definition }: ComponentMutation): CanvasSnapshot {
  const previous = board.components.find(row => row.id === definition.id);
  if (!previous) rejectInput('canvas.component.missing', `The component was not found on this board: ${diagnosticLabel(definition.id)}.`);
  // Omitted optional fields keep their stored value, so a text edit cannot silently drop HTML.
  const merged: CanvasComponent = { ...previous, ...definition };
  validateDefinition({ definition: merged, html });
  const next = { ...board, components: board.components.map(row => row.id === merged.id ? merged : row) };
  const instances = board.instances.filter(row => row.componentId === merged.id)
    .map(instance => withCheckedProps({ definition: merged, instance }));
  return materialize({ board: next, html, definition: merged, instances });
}

export function bindComponent({ board, html, instance }: Omit<ComponentMutation, 'definition'> & { instance: CanvasInstance }): CanvasSnapshot {
  const definition = board.components.find(row => row.id === instance.componentId);
  if (!definition) rejectInput('canvas.component.missing', `The component was not found on this board: ${diagnosticLabel(instance.componentId)}.`);
  return linkComponent({ board, html, definition, instance });
}

type InstanceTarget = Pick<CanvasInstance, 'screenId' | 'handle'>;

function boundInstance(board: CanvasSnapshot, target: InstanceTarget): CanvasInstance {
  const instance = board.instances.find(row => sameInstance(row, target));
  if (!instance) rejectInput('canvas.component.unbound', `The element does not have a linked component: ${diagnosticLabel(target.handle)}.`);
  return instance;
}

function boundDefinition(board: CanvasSnapshot, instance: CanvasInstance): CanvasComponent {
  const definition = board.components.find(row => row.id === instance.componentId);
  if (!definition) rejectInput('canvas.component.missing', `The linked component definition is missing: ${diagnosticLabel(instance.componentId)}.`);
  return definition;
}

export function detachComponent({ board, target }: { board: CanvasSnapshot; target: InstanceTarget }): CanvasSnapshot {
  boundInstance(board, target);
  // Preserve the saved bytes even when an older binding is nested or its definition is missing.
  return { ...board, instances: board.instances.filter(row => !sameInstance(row, target)) };
}

export function setComponentProps({ board, html, target, props }: Omit<ComponentMutation, 'definition'> & {
  target: InstanceTarget; props: unknown;
}): CanvasSnapshot {
  const instance = boundInstance(board, target);
  const definition = boundDefinition(board, instance);
  const changes = instanceProps({ definition, value: props });
  return saveProps({ board, html, definition, instance, props: { ...instance.props, ...changes } });
}

export function resetComponentProps({ board, html, target, names }: Omit<ComponentMutation, 'definition'> & {
  target: InstanceTarget; names: readonly string[];
}): CanvasSnapshot {
  const instance = boundInstance(board, target);
  const definition = boundDefinition(board, instance);
  const props = { ...instance.props };
  for (const name of names) delete props[name];
  return saveProps({ board, html, definition, instance, props });
}

function saveProps({ board, html, definition, instance, props }: ComponentMutation & {
  instance: CanvasInstance; props: Readonly<Record<string, string | boolean>>;
}): CanvasSnapshot {
  const { props: _previous, ...binding } = instance;
  // Omit the map when no explicit values remain so older snapshots keep the optional shape.
  const updated = withCheckedProps({ definition, instance: Object.keys(props).length ? { ...binding, props } : binding });
  const instances = board.instances.map(row => sameInstance(row, instance) ? updated : row);
  return materialize({ board: { ...board, instances }, html, definition, instances: [updated] });
}

export function patchLinkedOverride({ board, target, text }: {
  board: CanvasSnapshot; target: Pick<CanvasInstance, 'screenId' | 'handle'>; text: string;
}): CanvasSnapshot {
  const instance = board.instances.find(row => sameInstance(row, target));
  if (!instance) return board;
  withCheckedProps({ definition: boundDefinition(board, instance), instance: { ...instance, override: text } });
  return { ...board, instances: board.instances.map(row => row === instance ? { ...row, override: text } : row) };
}
