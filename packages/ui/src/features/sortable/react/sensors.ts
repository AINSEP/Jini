/**
 * @file Mouse, touch and keyboard sensors for rows whose focusable element is the host's own link
 * or button inside the sortable wrapper.
 */
import {
  KeyboardSensor, PointerSensor, TouchSensor, useSensor, useSensors,
  type Activators, type KeyboardSensorOptions, type PointerSensorOptions, type PointerSensorProps, type SensorDescriptor, type TouchSensorOptions,
} from '@dnd-kit/core';
import type { PointerEvent as ReactPointerEvent, SyntheticEvent, TouchEvent as ReactTouchEvent } from 'react';
import { sortableKeyboardCoordinates } from './collision.js';

/** Presses on these never start a drag. */
const NO_DRAG = '[data-part="menu-button"], input, textarea, select, [contenteditable="true"]';

function startsOnRow(event: SyntheticEvent) {
  const target = event.target instanceof Element ? event.target : null;
  return !target?.closest(NO_DRAG);
}

const pointerStart = PointerSensor.activators[0];
const touchStart = TouchSensor.activators[0];

/**
 * A release can happen without the page hearing of it, and the stock sensor then drags on until a
 * click or Escape. Calls `lost` when the pointer capture ends first, or when the pointer moves with
 * no button held. Returns the function that stops watching, to call once the sensor has ended.
 */
function watchForLostRelease(root: HTMLElement, pointerId: number, lost: () => void) {
  const captureLost = (event: PointerEvent) => {
    // A child of the row that captured the press also reports losing it, when the drag takes over.
    if (event.target === root && event.pointerId === pointerId) lost();
  };
  const moved = (event: PointerEvent) => {
    if (event.pointerId === pointerId && event.buttons === 0) lost();
  };
  root.addEventListener('lostpointercapture', captureLost);
  // Capture phase: ahead of the sensor's own listener, which would start or move the drag.
  root.ownerDocument.addEventListener('pointermove', moved, true);
  return () => {
    root.removeEventListener('lostpointercapture', captureLost);
    root.ownerDocument.removeEventListener('pointermove', moved, true);
  };
}

/** The stock pointer sensor, except Ctrl/Cmd presses (open in new tab, macOS context click) and menu buttons.
 * Mouse drags use pointer capture so releasing outside the document still ends the drag, and a drag
 * whose release never arrives is cancelled. */
export class RowMouseSensor extends PointerSensor {
  constructor(props: PointerSensorProps) {
    const event = props.event as PointerEvent;
    const root = (event.target as Element).ownerDocument.documentElement;
    let unwatch: (() => void) | undefined;
    // The sensor ends on the release, before the capture is dropped, so an ordinary drop is never
    // seen as a lost one.
    const end = () => {
      unwatch?.();
      if (root.hasPointerCapture?.(event.pointerId)) root.releasePointerCapture(event.pointerId);
    };
    super({
      ...props,
      onStart: (coordinates) => {
        // Capture only once the drag starts, so a plain click still reaches the link.
        // The root stays mounted when dragging moves a row between groups.
        root.setPointerCapture?.(event.pointerId);
        props.onStart(coordinates);
      },
      onEnd: () => {
        end();
        props.onEnd();
      },
      onCancel: () => {
        end();
        props.onCancel();
      },
    });
    // dnd-kit types its cancel as private; it is the one path that also removes its own listeners.
    const sensor = this as unknown as { handleCancel: () => void };
    unwatch = watchForLostRelease(root, event.pointerId, () => sensor.handleCancel());
  }

  static override activators = [{
    eventName: 'onPointerDown' as const,
    handler: (event: ReactPointerEvent, options: PointerSensorOptions) => {
      const { pointerType, ctrlKey, metaKey } = event.nativeEvent;
      // Touch has its own long-press sensor. Ctrl/Cmd clicks keep their native behavior.
      // The old activation filter used the stock mouse sensor, except Ctrl/Cmd presses
      // (open in new tab, macOS context click) and menu buttons. Keep those exclusions for pointer activation.
      if (pointerType !== 'mouse' || ctrlKey || metaKey || !startsOnRow(event)) return false;
      return pointerStart?.handler(event, options) ?? false;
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
