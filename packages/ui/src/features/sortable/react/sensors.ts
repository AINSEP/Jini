/**
 * @file Mouse, touch and keyboard sensors for rows whose focusable element is the host's own link
 * or button inside the sortable wrapper.
 */
import {
  KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors,
  type Activators, type KeyboardSensorOptions, type MouseSensorOptions, type SensorDescriptor, type TouchSensorOptions,
} from '@dnd-kit/core';
import type { MouseEvent as ReactMouseEvent, SyntheticEvent, TouchEvent as ReactTouchEvent } from 'react';
import { sortableKeyboardCoordinates } from './collision.js';

/** Presses on these never start a drag. */
const NO_DRAG = '[data-part="menu-button"], input, textarea, select, [contenteditable="true"]';

function startsOnRow(event: SyntheticEvent) {
  const target = event.target instanceof Element ? event.target : null;
  return !target?.closest(NO_DRAG);
}

const mouseStart = MouseSensor.activators[0];
const touchStart = TouchSensor.activators[0];

/** The stock mouse sensor, except Ctrl/Cmd presses (open in new tab, macOS context click) and menu buttons. */
export class RowMouseSensor extends MouseSensor {
  static override activators = [{
    eventName: 'onMouseDown' as const,
    handler: (event: ReactMouseEvent, options: MouseSensorOptions) => {
      const { ctrlKey, metaKey } = event.nativeEvent;
      if (ctrlKey || metaKey || !startsOnRow(event) || !mouseStart) return false;
      return mouseStart.handler(event, options);
    },
  }];
}

export class RowTouchSensor extends TouchSensor {
  static override activators = [{
    eventName: 'onTouchStart' as const,
    handler: (event: ReactTouchEvent, options: TouchSensorOptions) => Boolean(startsOnRow(event) && touchStart?.handler(event, options)),
  }];
}

const keyboardCodes = { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] };

/** A plain start key (no modifiers, so Alt+Arrow and Shift+F10 stay free) inside `row`. */
function isStartKey(event: SyntheticEvent<Element, KeyboardEvent>, start: readonly string[], row: HTMLElement | null) {
  const { code, altKey, ctrlKey, metaKey, shiftKey } = event.nativeEvent;
  if (!start.includes(code) || altKey || ctrlKey || metaKey || shiftKey || !startsOnRow(event)) return false;
  return !row || (event.target instanceof Node && row.contains(event.target));
}

/**
 * The stock keyboard sensor only starts when the wrapper itself has focus. Here the focus is on the
 * host's link or button inside it, so Space anywhere in the row starts the drag. Enter is left to
 * the link, so it still navigates.
 */
export class RowKeyboardSensor extends KeyboardSensor {
  static override activators: Activators<KeyboardSensorOptions> = [{
    eventName: 'onKeyDown',
    handler: (event: SyntheticEvent<Element, KeyboardEvent>, { keyboardCodes: codes = keyboardCodes, onActivation }, { active }) => {
      if (!isStartKey(event, codes.start, active.activatorNode.current)) return false;
      event.preventDefault();
      onActivation?.({ event: event.nativeEvent });
      return true;
    },
  }];
}

/**
 * The default sensors: a 5 px mouse threshold so clicks still navigate, a 250 ms touch long-press so
 * a swipe still scrolls, and Space for keyboard drags.
 */
export function useSortableSensors(): SensorDescriptor<object>[] {
  return useSensors(
    useSensor(RowMouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(RowTouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(RowKeyboardSensor, { keyboardCodes, coordinateGetter: sortableKeyboardCoordinates }),
  );
}
