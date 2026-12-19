import type { CanvasComponent, CanvasInstance, CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { CanvasElement, CanvasHtmlPort, CanvasSourceRange } from '../ports.js';
import { renderComponentHtml, validateComponent } from './component-html.js';
import { invalid } from './input.js';
import { elementByHandle, elementsFor, patchElement, replaceScreen, screenById } from './screen.js';

type ComponentMutation = { board: CanvasSnapshot; html: CanvasHtmlPort; definition: CanvasComponent };

function innerRange(element: CanvasElement): CanvasSourceRange {
  const range = element.inner ?? element.text;
  if (!range) invalid('The linked element has no safe inner source range for component HTML. Details: canvas.component.inner-range');
  return range;
}

function assertHandles({ screen, html, fragment, range }: {
  screen: CanvasScreen; html: CanvasHtmlPort; fragment: string; range: CanvasSourceRange;
}): void {
  const injected = html.elements({ html: fragment }).map(row => row.handle);
  const repeated = injected.find((handle, index) => injected.indexOf(handle) !== index);
  if (repeated) invalid(`The component HTML repeats the element handle "${repeated}". Details: canvas.component.duplicate-handle`);
  const outside = new Set(html.elements({ html: screen.html })
    .filter(row => row.start < range.start || row.start >= range.end)
    .map(row => row.handle));
  const collision = injected.find(handle => outside.has(handle));
  if (collision) invalid(`The component HTML reuses the element handle "${collision}" that is already on this screen. Details: canvas.component.handle-collision`);
}

function materialize({ board, html, definition, instance }: ComponentMutation & { instance: CanvasInstance }): CanvasSnapshot {
  const screen = screenById({ board, screenId: instance.screenId });
  const element = elementByHandle({ screen, html, handle: instance.handle });
  if (definition.html === undefined) {
    return replaceScreen({ board, replacement: patchElement({ screen, element, text: instance.override ?? definition.text }) });
  }
  const range = innerRange(element);
  const fragment = renderComponentHtml({ html: definition.html, properties: definition.properties, props: instance.props });
  assertHandles({ screen, html, fragment, range });
  const replacement = { ...screen, html: screen.html.slice(0, range.start) + fragment + screen.html.slice(range.end) };
  const handles = new Set(elementsFor({ screen: replacement, html }).map(row => row.handle));
  const orphan = [...board.instances, ...board.hotspots].find(row => row.screenId === screen.id && !handles.has(row.handle));
  if (orphan) invalid(`The component HTML would remove the referenced element "${orphan.handle}". Details: canvas.component.referenced-handle`);
  return replaceScreen({ board, replacement });
}

/** Validates one instance's property values against its definition's declared types. */
function instanceProps({ definition, value }: {
  definition: CanvasComponent; value: unknown;
}): Readonly<Record<string, string | boolean>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('Expected a component property value object. Details: canvas.component.props-object');
  const entries = Object.entries(value as Readonly<Record<string, unknown>>);
  if (entries.length === 0) invalid('Supply at least one component property value. Details: canvas.component.empty-props');
  const properties = definition.properties ?? {};
  const checked = entries.map(([name, raw]) => {
    const type = Object.hasOwn(properties, name) ? properties[name] : undefined;
    if (!type) invalid(`The component "${definition.id}" does not declare the property "${name}". Details: canvas.component.unknown-property`);
    if (type === 'text') {
      if (typeof raw !== 'string' || raw.length > 16_000) invalid(`Expected bounded text for the component property "${name}". Details: canvas.component.property-value`);
      return [name, raw] as const;
    }
    if (typeof raw !== 'boolean') invalid(`Expected true or false for the component property "${name}". Details: canvas.component.property-value`);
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
  validateComponent(definition);
  // The host parser is the authority on whether authored HTML is safely addressable.
  if (definition.html !== undefined) html.elements({ html: definition.html });
}

export function defineComponent({ board, html, definition, instance }: ComponentMutation & { instance?: CanvasInstance | undefined }): CanvasSnapshot {
  if (board.components.some(row => row.id === definition.id)) invalid('A component with this identifier already exists.');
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
  if (board.instances.some(row => sameInstance(row, instance))) invalid('The element already has a linked component.');
  return { ...materialize({ ...required, instance }), instances: [...board.instances, instance] };
}

export function updateComponent({ board, html, definition }: ComponentMutation): CanvasSnapshot {
  const previous = board.components.find(row => row.id === definition.id);
  if (!previous) invalid('The component was not found on this board.');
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
  if (!definition) invalid('The component was not found on this board.');
  return linkComponent({ board, html, definition, instance });
}

export function detachComponent({ board, html, target }: Omit<ComponentMutation, 'definition'> & {
  target: Pick<CanvasInstance, 'screenId' | 'handle'>;
}): CanvasSnapshot {
  const instance = board.instances.find(row => sameInstance(row, target));
  if (!instance) invalid('The element does not have a linked component.');
  const definition = board.components.find(row => row.id === instance.componentId);
  if (!definition) invalid('The linked component definition is missing.');
  return { ...materialize({ board, html, instance, definition }), instances: board.instances.filter(row => !sameInstance(row, target)) };
}

export function setComponentProps({ board, html, target, props }: Omit<ComponentMutation, 'definition'> & {
  target: Pick<CanvasInstance, 'screenId' | 'handle'>; props: unknown;
}): CanvasSnapshot {
  const instance = board.instances.find(row => sameInstance(row, target));
  if (!instance) invalid('The element does not have a linked component.');
  const definition = board.components.find(row => row.id === instance.componentId);
  if (!definition) invalid('The linked component definition is missing.');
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
