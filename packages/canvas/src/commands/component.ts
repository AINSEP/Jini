import type { CanvasComponent, CanvasInstance, CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { CanvasElement, CanvasHtmlPort, CanvasSourceAnalyzer, CanvasSourceRange } from '../ports.js';
import { renderComponentHtml, requireAnalysis, validateComponent } from './component-html.js';
import { diagnosticLabel, rejectInput } from './input.js';
import { elementByHandle, elementsFor, patchElement, replaceScreen, screenById } from './screen.js';

type ComponentMutation = { board: CanvasSnapshot; html: CanvasHtmlPort; definition: CanvasComponent };

function componentTarget({ screen, element, analyze }: {
  screen: CanvasScreen; element: CanvasElement; analyze: CanvasSourceAnalyzer;
}): { range: CanvasSourceRange; contextTag: string } {
  const range = element.inner;
  // The scan must supply the writable span. Analysis confirms its context and exact boundaries.
  if (!range) rejectInput('canvas.component.inner-range', 'The linked element has no safe inner source range for component HTML.');
  const nodes = analyze({ html: screen.html }).nodes.filter(node => node.opening?.start === element.start);
  const node = nodes[0];
  if (nodes.length !== 1 || node?.handle !== element.handle || node.opening?.end !== element.openEnd ||
    node.inner?.start !== range.start || node.inner.end !== range.end) {
    rejectInput('canvas.component.inner-range', 'The linked element has no safe inner source range for component HTML.');
  }
  return { range, contextTag: node.tag };
}

function assertHandles({ screen, html, fragment, range }: {
  screen: CanvasScreen; html: CanvasHtmlPort; fragment: string; range: CanvasSourceRange;
}): void {
  const injected = html.elements({ html: fragment }).map(row => row.handle);
  const repeated = injected.find((handle, index) => injected.indexOf(handle) !== index);
  if (repeated) rejectInput('canvas.component.duplicate-handle', `The component HTML repeats the element handle "${diagnosticLabel(repeated)}".`);
  const outside = new Set(html.elements({ html: screen.html })
    .filter(row => row.start < range.start || row.start >= range.end)
    .map(row => row.handle));
  const collision = injected.find(handle => outside.has(handle));
  if (collision) rejectInput('canvas.component.handle-collision', `The component HTML reuses the element handle "${diagnosticLabel(collision)}" that is already on this screen.`);
}

function materialize({ board, html, definition, instance }: ComponentMutation & { instance: CanvasInstance }): CanvasSnapshot {
  const screen = screenById({ board, screenId: instance.screenId });
  const element = elementByHandle({ screen, html, handle: instance.handle });
  if (definition.html === undefined) {
    return replaceScreen({ board, replacement: patchElement({ screen, element, text: instance.override ?? definition.text }) });
  }
  const analyze = requireAnalysis(html);
  const { range, contextTag } = componentTarget({ screen, element, analyze });
  const fragment = renderComponentHtml({ source: definition.html, properties: definition.properties, props: instance.props, analyze, contextTag });
  assertHandles({ screen, html, fragment, range });
  const replacement = { ...screen, html: screen.html.slice(0, range.start) + fragment + screen.html.slice(range.end) };
  // TODO(job 04): verify the final tree outside the slot, including discarded closing tags
  // that fragment analysis does not report, and ownership of all linked descendants.
  const handles = new Set(elementsFor({ screen: replacement, html }).map(row => row.handle));
  const orphan = [...board.instances, ...board.hotspots].find(row => row.screenId === screen.id && !handles.has(row.handle));
  if (orphan) rejectInput('canvas.component.referenced-handle', `The component HTML would remove the referenced element "${diagnosticLabel(orphan.handle)}".`);
  return replaceScreen({ board, replacement });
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
  if (instance.props === undefined) return instance;
  return { ...instance, props: instanceProps({ definition, value: instance.props }) };
}

function validateDefinition({ definition, html }: { definition: CanvasComponent; html: CanvasHtmlPort }): void {
  validateComponent(definition, html);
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
  return { ...materialize({ ...required, instance }), instances: [...board.instances, instance] };
}

export function updateComponent({ board, html, definition }: ComponentMutation): CanvasSnapshot {
  const previous = board.components.find(row => row.id === definition.id);
  if (!previous) rejectInput('canvas.component.missing', `The component was not found on this board: ${diagnosticLabel(definition.id)}.`);
  // Omitted optional fields keep their stored value, so a text edit cannot silently drop HTML.
  const merged: CanvasComponent = { ...previous, ...definition };
  validateDefinition({ definition: merged, html });
  const next = { ...board, components: board.components.map(row => row.id === merged.id ? merged : row) };
  return board.instances.filter(row => row.componentId === merged.id).reduce<CanvasSnapshot>(
    (current, instance) => materialize({ board: current, html, definition: merged, instance: withCheckedProps({ definition: merged, instance }) }), next,
  );
}

export function bindComponent({ board, html, instance }: Omit<ComponentMutation, 'definition'> & { instance: CanvasInstance }): CanvasSnapshot {
  const definition = board.components.find(row => row.id === instance.componentId);
  if (!definition) rejectInput('canvas.component.missing', `The component was not found on this board: ${diagnosticLabel(instance.componentId)}.`);
  return linkComponent({ board, html, definition, instance });
}

export function detachComponent({ board, html, target }: Omit<ComponentMutation, 'definition'> & {
  target: Pick<CanvasInstance, 'screenId' | 'handle'>;
}): CanvasSnapshot {
  const instance = board.instances.find(row => sameInstance(row, target));
  if (!instance) rejectInput('canvas.component.unbound', `The element does not have a linked component: ${diagnosticLabel(target.handle)}.`);
  const definition = board.components.find(row => row.id === instance.componentId);
  if (!definition) rejectInput('canvas.component.missing', `The linked component definition is missing: ${diagnosticLabel(instance.componentId)}.`);
  return { ...materialize({ board, html, instance, definition }), instances: board.instances.filter(row => !sameInstance(row, target)) };
}

export function setComponentProps({ board, html, target, props }: Omit<ComponentMutation, 'definition'> & {
  target: Pick<CanvasInstance, 'screenId' | 'handle'>; props: unknown;
}): CanvasSnapshot {
  const instance = board.instances.find(row => sameInstance(row, target));
  if (!instance) rejectInput('canvas.component.unbound', `The element does not have a linked component: ${diagnosticLabel(target.handle)}.`);
  const definition = board.components.find(row => row.id === instance.componentId);
  if (!definition) rejectInput('canvas.component.missing', `The linked component definition is missing: ${diagnosticLabel(instance.componentId)}.`);
  const changes = instanceProps({ definition, value: props });
  const updated: CanvasInstance = { ...instance, props: { ...instance.props, ...changes } };
  const instances = board.instances.map(row => sameInstance(row, target) ? updated : row);
  return materialize({ board: { ...board, instances }, html, definition, instance: updated });
}

export function patchLinkedOverride({ board, target, text }: {
  board: CanvasSnapshot; target: Pick<CanvasInstance, 'screenId' | 'handle'>; text: string;
}): CanvasSnapshot {
  return { ...board, instances: board.instances.map(row => sameInstance(row, target) ? { ...row, override: text } : row) };
}
