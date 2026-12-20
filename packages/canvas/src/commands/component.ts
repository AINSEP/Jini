import type { CanvasComponent, CanvasComponentVariant, CanvasInstance, CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { CanvasElement, CanvasHtmlPort, CanvasSourceNode, CanvasSourceRange } from '../ports.js';
import { renderComponentHtml, requireAnalysis, validateComponent } from './component-html.js';
import { diagnosticLabel, fieldError, id, rejectInput, string } from './input.js';
import { assertSwapTarget, swapReference, swapRenderer } from './swap.js';
import type { Mutation } from './mutations.js';
import { readVariantKey, sameAxes, sameVariant, variantRow } from './variant.js';
import { assertComponentEdit, elementByHandle, elementsFor, escapeText, screenById } from './screen.js';

type ComponentMutation = { board: CanvasSnapshot; html: CanvasHtmlPort; definition: CanvasComponent };

function componentTarget({ element, nodes }: {
  element: CanvasElement; nodes: readonly CanvasSourceNode[];
}): { range: CanvasSourceRange; contextTag: string; closingLength: number } {
  const range = element.inner;
  const matches = nodes.filter(node => node.opening?.start === element.start);
  const node = matches[0];
  // The scan must supply the writable span. Analysis confirms its context and exact boundaries.
  if (!range || matches.length !== 1 || !node || !matchesTarget(node, element, range)) {
    rejectInput('canvas.component.inner-range', 'The linked element has no safe inner source range for component HTML.');
  }
  return { range, contextTag: node.tag, closingLength: node.outer!.end - range.end };
}

function matchesTarget(node: CanvasSourceNode, element: CanvasElement, range: CanvasSourceRange): boolean {
  return node.outer !== undefined && node.handle === element.handle && node.opening?.end === element.openEnd &&
    node.inner?.start === range.start && node.inner.end === range.end;
}

type ComponentEdit = { element: CanvasElement; range: CanvasSourceRange; fragment: string; closingLength?: number };

const screenLimit = 256 * 1024;
const operationLimit = 2 * 1024 * 1024;

function expansionLimit(limit: number): never {
  return rejectInput('canvas.component.limit', `Expansion exceeds ${limit} bytes.`);
}

function renderEdit({ definition, instance, element, nodes, analyze, swap }: {
  definition: CanvasComponent; instance: CanvasInstance; element: CanvasElement;
  nodes: readonly CanvasSourceNode[]; analyze: CanvasHtmlPort['analyze']; swap: ReturnType<typeof swapRenderer>;
}): ComponentEdit {
  if (definition.html === undefined) {
    // Keep the existing scan-only text edit and its diagnostics.
    const range = element.text;
    if (!range) rejectInput('canvas.handle.unsafe', `Only a safely bounded text leaf can be edited. Cannot safely edit the source range of ${diagnosticLabel(element.handle)}.`);
    return { element, range, fragment: escapeText(instance.override ?? definition.text) };
  }
  const { range, contextTag, closingLength } = componentTarget({ element, nodes });
  const fragment = renderComponentHtml({
    source: selectedHtml(definition, instance), properties: definition.properties, props: instance.props, analyze: analyze!, contextTag,
    handle: instance.handle, swap: (name, targetId) => swap(definition, name, targetId),
  });
  return { element, range, fragment, closingLength };
}

function selectedHtml(definition: CanvasComponent, instance: CanvasInstance): string {
  // Resolve the row before applying the same property overrides used by the base.
  return instance.variant === undefined ? definition.html! : variantRow(definition, instance.variant).html;
}

function contextChanged(handle: string): never {
  const label = diagnosticLabel(handle);
  return rejectInput('canvas.component.context', `Slot content changes the parent structure of ${label}.`);
}

function sourceOwner(edits: readonly ComponentEdit[], offset: number): ComponentEdit | undefined {
  let low = 0;
  let high = edits.length;
  // Edits use sorted, disjoint spans. Parse tree order can differ from source order.
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (edits[middle]!.range.end <= offset) low = middle + 1;
    else high = middle;
  }
  const candidate = edits[low];
  return candidate && candidate.range.start <= offset ? candidate : undefined;
}

function assertNodeContext(node: CanvasSourceNode, edits: readonly ComponentEdit[], owner: ComponentEdit | undefined, root: ComponentEdit | undefined): void {
  // Foster parenting can move a node out of its authored slot or pull a sibling inside.
  if (node.opening) {
    const authoredOwner = sourceOwner(edits, node.opening.start);
    if (authoredOwner !== owner) contextChanged((authoredOwner ?? owner)!.element.handle);
  }
  // The instance close tag must remain at its original boundary after shifting offsets.
  if (root?.closingLength !== undefined && !matchesRenderedRoot(node, root)) contextChanged(root.element.handle);
}

const tableContexts: ReadonlySet<string> = new Set(['table', 'tbody', 'thead', 'tfoot', 'tr', 'colgroup']);

function matchesRenderedRoot(node: CanvasSourceNode, root: ComponentEdit): boolean {
  if (node.inner) return matchesTarget(node, root.element, root.range);
  // A table insertion context can foster-parent literal text outside the root.
  if (tableContexts.has(node.tag)) return false;
  // Literal less-than text accepted by the slot analyzer can mark the parent recovered.
  // The final parse still provides the explicit outer end, which must be the original close.
  return node.handle === root.element.handle && node.opening?.end === root.range.start &&
    node.outer?.end === root.range.end + root.closingLength! && /<[^a-zA-Z!/?]/u.test(root.fragment);
}

function outsideTree(nodes: readonly CanvasSourceNode[], edits: readonly ComponentEdit[]) {
  const result: unknown[] = [];
  const parentIndexes: number[] = [];
  const owners: (ComponentEdit | undefined)[] = [];
  const roots = new Map(edits.map(edit => [edit.element.start, edit]));
  for (const node of nodes) {
    const parent = node.parent ?? -1;
    const owner = owners[parent];
    const root = roots.get(node.opening?.start ?? -1);
    assertNodeContext(node, edits, owner, root);
    owners.push(owner ?? root);
    parentIndexes.push(result.length);
    // Children inside the replacement can change. Keep the outer tree and root ancestry.
    if (owner) continue;
    result.push([parentIndexes[parent] ?? null, node.namespace, node.tag, node.raw,
      node.attributes.map(({ name, value, namespace, prefix }) => [name, value, namespace, prefix]),
      root ? null : node.directText]);
  }
  return result;
}

function referencedHandles(board: CanvasSnapshot, screenId: string): string[] {
  return [...board.instances, ...board.hotspots].filter(row => row.screenId === screenId).map(row => row.handle);
}

function assertReferences(before: ReadonlyMap<string, string | undefined>, after: ReadonlyMap<string, string | undefined>, references: readonly string[]): void {
  for (const handle of references) {
    const label = diagnosticLabel(handle);
    // A stable name must stay on the same instance rather than silently retargeting.
    if (!after.has(handle)) rejectInput('canvas.component.referenced-handle', `The component HTML would remove the referenced element "${label}".`);
    if (before.get(handle) !== after.get(handle)) contextChanged(handle);
  }
}

function checkRenderedHandles(nodes: readonly CanvasSourceNode[], edits: readonly ComponentEdit[]) {
  const handles = new Map<string, string | undefined>();
  const outside = new Set(nodes.filter(node => !sourceOwner(edits, node.opening?.start ?? -1)).map(node => node.handle));
  for (const { handle, opening } of nodes) {
    if (handle === undefined) continue;
    // A handle identifies one source element across the final screen.
    if (handles.has(handle)) {
      const label = diagnosticLabel(handle);
      // Preserve the collision diagnostic for a handle already present outside the slots.
      if (edits.length > 0 && outside.has(handle)) rejectInput('canvas.component.handle-collision', `The component HTML reuses the element handle "${label}" that is already on this screen.`);
      rejectInput('canvas.component.duplicate-handle', `The component HTML repeats the element handle "${label}".`);
    }
    handles.set(handle, sourceOwner(edits, opening?.start ?? -1)?.element.handle);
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

type RenderBinding = { definition: CanvasComponent; instance: CanvasInstance };

function renderScreen({ board, html, screen, bindings, budget, swap }: Omit<ComponentMutation, 'definition'> & {
  screen: CanvasScreen; bindings: readonly RenderBinding[]; budget: { bytes: number }; swap: ReturnType<typeof swapRenderer>;
}): CanvasScreen {
  // Dependents and direct instances can share a screen. Validate their combined edit once.
  const analyze = bindings.some(({ definition }) => definition.html !== undefined) ? requireAnalysis(html) : undefined;
  const nodes = analyze?.({ html: screen.html }).nodes ?? [];
  const elements = elementsFor({ screen, html });
  const edits = bindings.map(({ definition, instance }) => {
    const element = elementByHandle({ screen, html, handle: instance.handle, elements });
    assertComponentEdit({ board, screen, elements, element, includeDescendants: true });
    return renderEdit({ definition, instance, element, nodes, analyze, swap });
  });
  const result = spliceEdits(screen.html, edits);
  // Keep unchanged screen snapshots by identity and exclude them from the expansion budget.
  if (result.source === screen.html) return screen;
  budget.bytes += checkExpansion(result.source, budget.bytes);
  // Text-only edits use an escaped, proven leaf range and cannot relocate markup.
  if (analyze) {
    const rendered = analyze({ html: result.source }).nodes;
    if (JSON.stringify(outsideTree(nodes, edits)) !== JSON.stringify(outsideTree(rendered, result.shifted))) {
      contextChanged(bindings[0]!.instance.handle);
    }
    assertReferences(checkRenderedHandles(nodes, edits), checkRenderedHandles(rendered, result.shifted), referencedHandles(board, screen.id));
  }
  return { ...screen, html: result.source };
}

function utf8Length(source: string): number {
  let bytes = 0;
  // Iterate Unicode code points. Lone surrogates encode as the three-byte replacement character.
  for (const char of source) {
    const code = char.codePointAt(0)!;
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else bytes += code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function checkExpansion(source: string, previous: number): number {
  // UTF-8 cannot use fewer bytes than the source has UTF-16 code units.
  if (source.length > screenLimit) expansionLimit(screenLimit);
  const bytes = utf8Length(source);
  if (bytes > screenLimit) expansionLimit(screenLimit);
  if (previous + bytes > operationLimit) expansionLimit(operationLimit);
  return bytes;
}

function materialize({ board, html, bindings }: Omit<ComponentMutation, 'definition'> & { bindings: readonly RenderBinding[] }): CanvasSnapshot {
  const grouped = new Map<string, RenderBinding[]>();
  for (const binding of bindings) {
    const key = binding.instance.screenId;
    const group = grouped.get(key) ?? [];
    group.push(binding);
    grouped.set(key, group);
  }
  const budget = { bytes: 0 };
  const swap = swapRenderer(board, html);
  const replacements = new Map([...grouped].map(([screenId, bindings]) => [
    screenId, renderScreen({ board, html, screen: screenById({ board, screenId }), bindings, budget, swap }),
  ]));
  return { ...board, screens: board.screens.map(screen => replacements.get(screen.id) ?? screen) };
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
    return [name, checkedSlotValue(type, name, raw)] as const;
  });
  // fromEntries defines own keys, so a property literally named __proto__ stays data.
  return Object.fromEntries(checked);
}

function checkedSlotValue(type: NonNullable<CanvasComponent['properties']>[string], name: string, raw: unknown): string | boolean {
  if (type === 'swap') return id({ [`props.${name}`]: raw }, `props.${name}`);
  if (type === 'text') {
    if (typeof raw !== 'string' || raw.length > 16_000) rejectInput('canvas.component.property-value', `Expected bounded text for the component property "${diagnosticLabel(name)}".`);
    return raw;
  }
  if (typeof raw !== 'boolean') rejectInput('canvas.component.property-value', `Expected true or false for the component property "${diagnosticLabel(name)}".`);
  return raw;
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
  validateAnalyzedDefinition(definition, html, validateComponent(definition, html));
}

function validateAnalyzedDefinition(definition: CanvasComponent, html: CanvasHtmlPort, nodes: readonly CanvasSourceNode[]): void {
  checkRenderedHandles(nodes, []);
  // The host parser is the authority on whether authored HTML is safely addressable.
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
  return { ...materialize({ ...required, bindings: [{ definition, instance }] }), instances: [...board.instances, instance] };
}

export function updateComponent({ board, html, definition }: ComponentMutation): CanvasSnapshot {
  const previous = componentById(board, definition.id);
  // Omitted optional fields keep their stored value, so a text edit cannot silently drop HTML.
  const merged: CanvasComponent = { ...previous, ...definition };
  const dependents = swapDependents(board, merged.id);
  const reference = dependents[0]?.name;
  checkDefinitionUpdate(merged, html, reference);
  const next = replaceDefinition(board, merged);
  const direct = board.instances.filter(row => row.componentId === merged.id)
    .map(instance => ({ definition: merged, instance: withCheckedProps({ definition: merged, instance }) }));
  return materialize({ board: next, html, bindings: [...direct, ...dependents] });
}

function swapDependents(board: CanvasSnapshot, targetId: string): (RenderBinding & { name: string })[] {
  const definitions = new Map(board.components.map(definition => [definition.id, definition]));
  const dependents: (RenderBinding & { name: string })[] = [];
  for (const instance of board.instances) {
    const definition = definitions.get(instance.componentId);
    // Missing definitions have no declarations that can establish a swap reference.
    if (!definition) continue;
    const name = swapReference(definition, instance, targetId);
    if (name !== undefined) dependents.push({ definition, instance, name });
  }
  return dependents;
}

function checkDefinitionUpdate(definition: CanvasComponent, html: CanvasHtmlPort, reference: string | undefined): void {
  // An update must keep every stored row compatible, including rows without an instance.
  for (const source of [definition.html, ...(definition.variants ?? []).map(variant => variant.html)]) {
    const row = source === undefined ? definition : { ...definition, html: source };
    const nodes = validateComponent(row, html);
    // Keep every live swap address valid before applying any replacements.
    if (reference !== undefined) assertSwapTarget(row, nodes, reference);
    validateAnalyzedDefinition(row, html, nodes);
  }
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
  // Omit the map when no explicit values remain so older snapshots keep the optional shape.
  const { props: previous, ...binding } = instance;
  const updated = withCheckedProps({ definition, instance: { ...binding, ...(Object.keys(props).length ? { props } : {}) } });
  // Keep an override reset idempotent when the instance has no explicit values.
  if (!previous && !updated.props) return board;
  return saveInstance({ board, html, definition, instance: updated });
}

function saveInstance({ board, html, definition, instance }: ComponentMutation & { instance: CanvasInstance }): CanvasSnapshot {
  const instances = board.instances.map(row => sameInstance(row, instance) ? instance : row);
  return materialize({ board: { ...board, instances }, html, bindings: [{ definition, instance }] });
}

function componentById(board: CanvasSnapshot, componentId: string): CanvasComponent {
  const definition = board.components.find(row => row.id === componentId);
  if (!definition) rejectInput('canvas.component.missing', `The component was not found on this board: ${diagnosticLabel(componentId)}.`);
  return definition;
}

function replaceDefinition(board: CanvasSnapshot, definition: CanvasComponent): CanvasSnapshot {
  return { ...board, components: board.components.map(row => row.id === definition.id ? definition : row) };
}

function validateVariantHtml(definition: CanvasComponent, variant: CanvasComponentVariant, html: CanvasHtmlPort, reference?: string): void {
  // Every row must implement the same declared slots and safe source boundaries as the base.
  checkDefinitionUpdate({ ...definition, html: variant.html, variants: [] }, html, reference);
}

export function addComponentVariant({ board, input, html }: Mutation): CanvasSnapshot {
  const key = readVariantKey(input.key);
  const source = string(input, 'html');
  const definition = componentById(board, id(input, 'componentId'));
  // A text-only definition has no HTML slot contract for a variant to implement.
  if (definition.html === undefined) rejectInput('canvas.component.variant', `Give component ${diagnosticLabel(definition.id)} base HTML before adding a variant.`);
  const rows = definition.variants ?? [];
  if (rows.length >= 32) fieldError('variants', 'a matrix of at most 32 rows', 'Cannot add another variant.');
  // The first row defines the matrix axes. Later rows must match that shape.
  if (!sameAxes(rows[0]?.key ?? key, key)) {
    rejectInput('canvas.component.variant', `Choose the same axes as the existing variants of ${diagnosticLabel(definition.id)}.`);
  }
  // Matching every choice would make selection ambiguous.
  if (rows.some(row => sameVariant(row.key, key))) {
    rejectInput('canvas.component.variant', `Variant ${diagnosticLabel(JSON.stringify(key))} already exists.`);
  }
  const variant = { key, html: source };
  validateVariantHtml(definition, variant, html, swapDependents(board, definition.id)[0]?.name);
  return replaceDefinition(board, { ...definition, variants: [...rows, variant] });
}

export function removeComponentVariant({ board, input }: Mutation): CanvasSnapshot {
  const key = readVariantKey(input.key);
  const definition = componentById(board, id(input, 'componentId'));
  const row = variantRow(definition, key);
  const linked = board.instances.find(instance => instance.componentId === definition.id && sameVariant(instance.variant, key));
  // Removing an active row would strand an instance without a source for future renders.
  if (linked) rejectInput('canvas.component.in-use', `Detach or reset ${diagnosticLabel(linked.handle)} before removing this variant.`);
  const { variants, ...base } = definition;
  const remaining = variants!.filter(candidate => candidate !== row);
  return replaceDefinition(board, remaining.length ? { ...base, variants: remaining } : base);
}

export function setComponentVariant({ board, input, html }: Mutation): CanvasSnapshot {
  const key = input.key === null ? null : readVariantKey(input.key);
  const target = { screenId: id(input, 'screenId'), handle: id(input, 'handle') };
  const instance = boundInstance(board, target);
  const definition = boundDefinition(board, instance);
  const row = key === null ? undefined : variantRow(definition, key);
  const { variant, ...binding } = instance;
  // An exact repeat needs neither a re-render nor a new checkpoint.
  if (sameVariant(variant, row?.key)) return board;
  const updated = row ? { ...binding, variant: row.key } : binding;
  return saveInstance({ board, html, definition, instance: withCheckedProps({ definition, instance: updated }) });
}

export function patchLinkedOverride({ board, target, text }: {
  board: CanvasSnapshot; target: Pick<CanvasInstance, 'screenId' | 'handle'>; text: string;
}): CanvasSnapshot {
  const instance = board.instances.find(row => sameInstance(row, target));
  if (!instance) return board;
  withCheckedProps({ definition: boundDefinition(board, instance), instance: { ...instance, override: text } });
  return { ...board, instances: board.instances.map(row => row === instance ? { ...row, override: text } : row) };
}
