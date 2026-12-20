import type { CanvasComponent, CanvasComponentPropertyType, CanvasHotspot, CanvasInstance, CanvasSnapshot } from '../contracts.js';
import type { CanvasHtmlPort } from '../ports.js';
import { bindComponent, defineComponent, detachComponent, patchLinkedOverride, resetComponentProps, setComponentProps, updateComponent } from './component.js';
import { flowOptions, replaceHotspot } from './flow.js';
import { choice, diagnosticLabel, fieldError, id, invalid, number, record, rejectInput, string, type Input } from './input.js';
import { assertComponentEdit, elementByHandle, elementsFor, patchElement, replaceScreen, screenById } from './screen.js';
import { setToken } from './token.js';

export interface Mutation {
  board: CanvasSnapshot;
  input: Input;
  html: CanvasHtmlPort;
}

function target(input: Input): Pick<CanvasInstance, 'screenId' | 'handle'> {
  return { screenId: id(input, 'screenId'), handle: id(input, 'handle') };
}

export function link({ board, input, html }: Mutation): CanvasSnapshot {
  const { screenId, handle } = target(input);
  const screen = screenById({ board, screenId });
  elementByHandle({ screen, html, handle });
  const action = choice(input, 'action', ['navigate', 'back', 'overlay']);
  const base: CanvasHotspot = { id: id(input, 'hotspotId'), screenId, handle, action, ...flowOptions(input) };
  // Back resolves from playback history and must never carry a destination.
  if (action === 'back') {
    // The legacy diagnostic prefix is retained for existing callers.
    if (input.targetId !== undefined) rejectInput('canvas.flow.target', 'A back hotspot does not have a target screen. back requires targetId to be omitted.');
    return replaceHotspot({ board, link: base });
  }
  // Give an omitted destination its action-specific diagnostic before checking its ID.
  if (input.targetId === undefined) rejectInput('canvas.flow.target', `${action} requires targetId.`);
  const targetId = id(input, 'targetId');
  screenById({ board, screenId: targetId });
  return replaceHotspot({ board, link: { ...base, targetId } });
}

export function unlink({ board, input }: Mutation): CanvasSnapshot {
  const hotspotId = id(input, 'hotspotId');
  return { ...board, hotspots: board.hotspots.filter(row => row.id !== hotspotId) };
}

export function setStart({ board, input }: Mutation): CanvasSnapshot {
  const screenId = id(input, 'screenId');
  screenById({ board, screenId });
  return { ...board, startScreenId: screenId };
}

export function setViewport({ board, input }: Mutation): CanvasSnapshot {
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const viewportWidth = number(input, 'width', { min: 240, max: 4096, integer: true });
  return replaceScreen({ board, replacement: { ...screen, viewportWidth } });
}

export function patchScreenElement({ board, input, html }: Mutation): CanvasSnapshot {
  const address = target(input);
  const screen = screenById({ board, screenId: address.screenId });
  const elements = elementsFor({ screen, html });
  const element = elementByHandle({ screen, html, handle: address.handle, elements });
  const text = input.text === undefined ? undefined : string(input, 'text');
  const style = input.style;
  if (text === undefined && style === undefined) invalid('Supply text or an allowlisted layout edit.');
  assertComponentEdit({ board, screen, elements, element, includeDescendants: text !== undefined });
  const next = text === undefined ? board : patchLinkedOverride({ board, target: address, text });
  return replaceScreen({ board: next, replacement: patchElement({ screen, element, text, style }) });
}

/** Parses the declared property types of a component definition from command input. */
function propertyTypes(value: unknown): Readonly<Record<string, CanvasComponentPropertyType>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    rejectInput('canvas.component.properties-object', 'Expected a component property type object.');
  }
  const entries = Object.entries(value as Input);
  // Keep the runtime limit in sync with the advertised schema, including direct callers.
  if (entries.length > 64) rejectInput('canvas.input.field', 'properties must contain at most 64 property types.');
  return Object.fromEntries(entries.map(([name, type]) => {
    if (!name || name.length > 300 || /[\u0000-\u001f\u007f]/u.test(name)) {
      rejectInput('canvas.component.property-name', 'Expected a stable component property name.');
    }
    if (type !== 'text' && type !== 'boolean' && type !== 'swap') {
      rejectInput('canvas.component.property-type', `Expected text, boolean, or swap for the component property "${diagnosticLabel(name)}".`);
    }
    // fromEntries retains literal own keys such as __proto__.
    return [name, type] as const;
  }));
}

function definition(input: Input): CanvasComponent {
  const base: CanvasComponent = { id: id(input, 'componentId'), text: string(input, 'text') };
  const html = input.html === undefined ? {} : { html: string(input, 'html') };
  const properties = input.properties === undefined ? {} : { properties: propertyTypes(input.properties) };
  return { ...base, ...html, ...properties };
}

function instance(input: Input): CanvasInstance {
  const override = input.override === undefined ? {} : { override: string(input, 'override') };
  const props = input.props === undefined ? {} : { props: record(input.props, 'props') as Readonly<Record<string, string | boolean>> };
  return { ...target(input), componentId: id(input, 'componentId'), ...override, ...props };
}

function hasBinding(input: Input): boolean {
  return input.screenId !== undefined || input.handle !== undefined || input.override !== undefined || input.props !== undefined;
}

export function createComponent({ board, input, html }: Mutation): CanvasSnapshot {
  const binding = hasBinding(input) ? instance(input) : undefined;
  return defineComponent({ board, html, definition: definition(input), instance: binding });
}

export function applyComponentUpdate({ board, input, html }: Mutation): CanvasSnapshot {
  return updateComponent({ board, html, definition: definition(input) });
}

export function applyComponentBind({ board, input, html }: Mutation): CanvasSnapshot {
  return bindComponent({ board, html, instance: instance(input) });
}

export function applyComponentDetach({ board, input }: Mutation): CanvasSnapshot {
  return detachComponent({ board, target: target(input) });
}

export function applyComponentSetProps({ board, input, html }: Mutation): CanvasSnapshot {
  return setComponentProps({ board, html, target: target(input), props: input.props });
}

export function applyComponentResetProps({ board, input, html }: Mutation): CanvasSnapshot {
  const { names } = input;
  // The runtime check also covers hosts invoking a registration without JSON Schema validation.
  if (!Array.isArray(names) || names.length < 1 || names.length > 64) fieldError('names', 'an array of 1–64 identifiers', 'Choose properties to reset.');
  const checked = Array.from(names, (name, index) => id({ [`names[${index}]`]: name }, `names[${index}]`));
  // Repeated names usually indicate an incorrectly constructed patch.
  if (new Set(checked).size !== checked.length) fieldError('names', 'unique identifiers', 'Choose each property only once.');
  return resetComponentProps({ board, html, target: target(input), names: checked });
}

export function applyToken({ board, input }: Mutation): CanvasSnapshot {
  const name = id(input, 'name');
  const type = choice(input, 'type', ['color', 'length', 'number']);
  return setToken({ board, token: { name, type, value: string(input, 'value') } });
}
