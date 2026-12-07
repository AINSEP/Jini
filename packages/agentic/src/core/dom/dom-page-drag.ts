import { ToolInputError } from '@jini-ai/core';
import { AGENT_ELEMENT_ATTRIBUTE, isValidElementHandle } from '@jini-ai/core/agent-handles';
import type { PageDragInput, PageDragMethod, ReorderPageList } from '@jini-ai/core/contracts/site/agentic-dom';
import type { DomTargetScope } from './dom-page-target-interactions.js';
import { publicElement } from './publication-filter.js';

type ReorderInput = Parameters<ReorderPageList>[0];
type Options = { signal?: AbortSignal };

interface Destination {
  readonly target: Element;
  readonly targetHandle: string;
  readonly list?: Element;
  readonly position?: ReorderInput;
  readonly from?: number;
}

function publishedHandle(element: Element): string | null {
  const handle = element.getAttribute(AGENT_ELEMENT_ATTRIBUTE);
  return handle !== null && isValidElementHandle({ handle }) ? handle : null;
}

function publishedRows(list: Element): readonly Element[] {
  return Array.from(list.children).filter(element => publishedHandle(element) !== null && publicElement({ element }));
}

function activeRegion({ scope, handle }: { scope: DomTargetScope; handle: string }): Element {
  const element = scope.region(handle);
  scope.assertActive({ element, handle, action: 'drag' });
  return element;
}

function listPosition(
  { scope, source, position }: { scope: DomTargetScope; source: Element; position: ReorderInput },
): Destination {
  const list = activeRegion({ scope, handle: position.listHandle });
  const rows = publishedRows(list);
  const from = rows.indexOf(source);
  const target = rows[position.index];
  if (from < 0 || !target) throw new ToolInputError({ message: 'Use a published row in this list and a position within its published rows.' });
  const targetHandle = publishedHandle(target)!;
  if (activeRegion({ scope, handle: targetHandle }) !== target) {
    throw new ToolInputError({ message: 'The published list row changed. Inspect the list before reordering.' });
  }
  return { target, targetHandle, list, position, from };
}

function destination(
  { scope, input, source }: { scope: DomTargetScope; input: PageDragInput; source: Element },
): Destination {
  if ('listHandle' in input) return listPosition({ scope, source, position: input });
  const target = activeRegion({ scope, handle: input.targetHandle });
  const parent = target.parentElement;
  const listHandle = parent && parent === source.parentElement && publishedHandle(parent);
  if (parent && listHandle) {
    const rows = publishedRows(parent);
    const position = { handle: input.handle, listHandle, index: rows.indexOf(target) };
    return listPosition({ scope, source, position });
  }
  return { target, targetHandle: input.targetHandle };
}

function pressReorderKey(
  { scope, position, upwards }: { scope: DomTargetScope; position: ReorderInput; upwards: boolean },
  { signal }: Options = {},
): void {
  const source = activeRegion({ scope, handle: position.handle });
  if (!(source instanceof HTMLElement)) throw new ToolInputError({ message: 'The published keyboard reorder control is not focusable.' });
  source.focus({ preventScroll: true });
  signal?.throwIfAborted();
  if (!source.matches(':focus')) throw new ToolInputError({ message: 'The reorder handle did not keep focus. Inspect the list before trying again.' });
  const init = { key: upwards ? 'ArrowUp' : 'ArrowDown', altKey: true, bubbles: true, cancelable: true, composed: true };
  const accepted = !source.dispatchEvent(new KeyboardEvent('keydown', init));
  if (scope.root.contains(source)) source.dispatchEvent(new KeyboardEvent('keyup', init));
  if (!accepted) throw new ToolInputError({ message: 'The list did not accept the advertised keyboard reorder shortcut.' });
}

function liveRowIndex({ scope, position }: { scope: DomTargetScope; position: ReorderInput }): number {
  const list = activeRegion({ scope, handle: position.listHandle });
  const row = activeRegion({ scope, handle: position.handle });
  return publishedRows(list).indexOf(row);
}

async function keyboardReorder(
  { scope, position, from }: { scope: DomTargetScope; position: ReorderInput; from: number },
  options: Options = {},
): Promise<void> {
  const delta = position.index - from;
  const steps = Math.abs(delta);
  if (steps > 32) throw new ToolInputError({ message: 'Keyboard reorder supports up to 32 positions per call. Choose a closer position first.' });
  for (let step = 1; step <= steps; step += 1) {
    pressReorderKey({ scope, position, upwards: delta < 0 }, options);
    // Do not issue the next key if the previous handler did not move the item one position.
    if (step === steps) return;
    await Promise.resolve();
    if (liveRowIndex({ scope, position }) !== from + step * Math.sign(delta)) {
      throw new ToolInputError({ message: 'The keyboard reorder did not advance one position. Inspect the current list order.' });
    }
  }
}

type DragPoint = { clientX: number; clientY: number };

function pointAt({ element, edge }: { element: Element; edge?: 'top' | 'bottom' }): DragPoint {
  const { x, y, width, height } = element.getBoundingClientRect();
  const vertical = edge === 'top' ? 0.25 : edge === 'bottom' ? 0.75 : 0.5;
  return { clientX: x + width / 2, clientY: y + height * vertical };
}

function pointerEvent({ type, buttons, point }: { type: string; buttons: number; point: DragPoint }): Event {
  const EventType = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  return new EventType(type, { ...point, buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true, composed: true, cancelable: true });
}

function dragEvent({ type, point, transfer }: { type: string; point: DragPoint; transfer: DataTransfer | null }): Event {
  const init = { ...point, bubbles: true, cancelable: true, composed: true, dataTransfer: transfer };
  if (typeof DragEvent === 'function') return new DragEvent(type, init);
  // Layout-free DOMs may implement neither DragEvent nor DataTransfer; avoid inventing a file payload.
  return Object.assign(new MouseEvent(type, init), { dataTransfer: transfer });
}

function dropEdge({ drop }: { drop: Destination }): { edge?: 'top' | 'bottom' } {
  if (drop.from === undefined || !drop.position) return {};
  return { edge: drop.from < drop.position.index ? 'bottom' : 'top' };
}

function landDrag(
  { scope, drop, transfer }: { scope: DomTargetScope; drop: Destination; transfer: DataTransfer | null },
  { signal }: Options = {},
): void {
  const { target, targetHandle } = drop;
  const point = pointAt({ element: target, ...dropEdge({ drop }) });
  const checkTarget = (): void => {
    signal?.throwIfAborted();
    if (activeRegion({ scope, handle: targetHandle }) !== target) {
      throw new ToolInputError({ message: 'The drop target changed. Inspect the page before dragging again.' });
    }
  };
  checkTarget();
  target.dispatchEvent(pointerEvent({ type: 'pointermove', buttons: 1, point }));
  checkTarget();
  target.dispatchEvent(dragEvent({ type: 'dragenter', point, transfer }));
  checkTarget();
  const accepted = !target.dispatchEvent(dragEvent({ type: 'dragover', point, transfer }));
  checkTarget();
  // A native HTML5 drop occurs only where a dragover handler accepts it.
  if (accepted) target.dispatchEvent(dragEvent({ type: 'drop', point, transfer }));
  if (scope.root.contains(target)) target.dispatchEvent(pointerEvent({ type: 'pointerup', buttons: 0, point }));
}

function dispatchDrag(
  { scope, source, drop }: { scope: DomTargetScope; source: Element; drop: Destination },
  options: Options = {},
): void {
  const point = pointAt({ element: source });
  const transfer = typeof DataTransfer === 'function' ? new DataTransfer() : null;
  options.signal?.throwIfAborted();
  source.dispatchEvent(pointerEvent({ type: 'pointerdown', buttons: 1, point }));
  let started = false;
  try {
    options.signal?.throwIfAborted();
    started = source.dispatchEvent(dragEvent({ type: 'dragstart', point, transfer }));
    if (!started) {
      throw new ToolInputError({ message: 'The source refused to start a drag. Inspect the control or use the app’s reorder controls.' });
    }
    options.signal?.throwIfAborted();
    source.dispatchEvent(dragEvent({ type: 'drag', point, transfer }));
    landDrag({ scope, drop, transfer }, options);
  } catch (error) {
    source.dispatchEvent(pointerEvent({ type: 'pointercancel', buttons: 0, point }));
    throw error;
  } finally {
    if (started) source.dispatchEvent(dragEvent({ type: 'dragend', point, transfer }));
  }
}

async function dispatchDrop(
  { scope, input, source, drop }: { scope: DomTargetScope; input: PageDragInput; source: Element; drop: Destination },
  options: Options = {},
): Promise<PageDragMethod> {
  options.signal?.throwIfAborted();
  const current = destination({ scope, input, source });
  if (activeRegion({ scope, handle: input.handle }) !== source || current.target !== drop.target) {
    throw new ToolInputError({ message: 'The drag source or destination changed. Inspect the page before dragging again.' });
  }
  if (current.position && current.from !== undefined && current.list?.getAttribute('data-agent-keyboard-reorder') === 'alt-arrow') {
    await keyboardReorder({ scope, position: current.position, from: current.from }, options);
    return 'keyboard-reorder';
  }
  scope.reveal({ element: current.target });
  dispatchDrag({ scope, source, drop: current }, options);
  return 'drag-events';
}

export async function dragPageTarget(
  { scope, input, reorder }: { scope: DomTargetScope; input: PageDragInput; reorder?: ReorderPageList | undefined },
  options: Options = {},
): Promise<PageDragMethod> {
  options.signal?.throwIfAborted();
  const source = activeRegion({ scope, handle: input.handle });
  const drop = destination({ scope, input, source });
  if (source === drop.target) throw new ToolInputError({ message: 'Choose a different drop target or position.' });
  scope.reveal({ element: source });
  options.signal?.throwIfAborted();
  const handled = drop.position && await reorder?.(drop.position, options);
  options.signal?.throwIfAborted();
  if (handled) return 'host-reorder';
  return dispatchDrop({ scope, input, source, drop }, options);
}
