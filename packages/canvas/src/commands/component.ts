import type { CanvasComponent, CanvasInstance, CanvasSnapshot } from '../contracts.js';
import type { CanvasHtmlPort } from '../ports.js';
import { invalid } from './input.js';
import { elementByHandle, patchElement, replaceScreen, screenById } from './screen.js';

type ComponentMutation = { board: CanvasSnapshot; html: CanvasHtmlPort; definition: CanvasComponent };

function materialize({ board, html, definition, instance }: ComponentMutation & { instance: CanvasInstance }): CanvasSnapshot {
  const screen = screenById({ board, screenId: instance.screenId });
  const element = elementByHandle({ screen, html, handle: instance.handle });
  return replaceScreen({ board, replacement: patchElement({ screen, element, text: instance.override ?? definition.text }) });
}

export function defineComponent({ board, html, definition, instance }: ComponentMutation & { instance?: CanvasInstance | undefined }): CanvasSnapshot {
  if (board.components.some(row => row.id === definition.id)) invalid('A component with this identifier already exists.');
  const next = { ...board, components: [...board.components, definition] };
  if (!instance) return next;
  return linkComponent({ board: next, html, definition, instance });
}

function sameInstance(left: CanvasInstance, right: Pick<CanvasInstance, 'screenId' | 'handle'>): boolean {
  return left.screenId === right.screenId && left.handle === right.handle;
}

function linkComponent(required: ComponentMutation & { instance: CanvasInstance }): CanvasSnapshot {
  const { board, instance } = required;
  if (board.instances.some(row => sameInstance(row, instance))) invalid('The element already has a linked component.');
  return { ...materialize(required), instances: [...board.instances, instance] };
}

export function updateComponent({ board, html, definition }: ComponentMutation): CanvasSnapshot {
  if (!board.components.some(row => row.id === definition.id)) invalid('The component was not found on this board.');
  const next = { ...board, components: board.components.map(row => row.id === definition.id ? definition : row) };
  return board.instances.filter(row => row.componentId === definition.id).reduce<CanvasSnapshot>(
    (current, instance) => materialize({ board: current, html, definition, instance }), next,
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

export function patchLinkedOverride({ board, target, text }: {
  board: CanvasSnapshot; target: Pick<CanvasInstance, 'screenId' | 'handle'>; text: string;
}): CanvasSnapshot {
  return { ...board, instances: board.instances.map(row => sameInstance(row, target) ? { ...row, override: text } : row) };
}
