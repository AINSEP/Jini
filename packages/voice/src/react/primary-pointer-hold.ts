import type { PointerEvent } from "react";
import type { HoldActions } from "./push-to-talk-session.js";

// Mouse, pen and touch can each have a primary pointer at the same time.
export function pointerInput(event?: PointerEvent<Element>) {
  return { trigger: "pointer", pointerId: event?.pointerId };
}

export interface PointerHoldHandlers {
  onPointerDown(event: PointerEvent<Element>): void;
  onPointerUp(event?: PointerEvent<Element>): void;
  onPointerCancel(event?: PointerEvent<Element>): void;
  onLostPointerCapture(event?: PointerEvent<Element>): void;
}

/** Spread onto a hold-to-talk button: a primary-button hold lasts until release, even off the button. */
export function primaryPointerHoldHandlers({ startHold, endHold, cancelHold }: HoldActions): PointerHoldHandlers {
  const release = (event?: PointerEvent<Element>) => {
    if (event?.isPrimary !== false) endHold(pointerInput(event));
  };
  return {
    onPointerDown: (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      // Capture delivers the release here wherever the pointer ends up.
      event.currentTarget.setPointerCapture?.(event.pointerId);
      startHold(pointerInput(event));
    },
    onPointerUp: release,
    onPointerCancel: (event?: PointerEvent<Element>) => {
      if (event?.isPrimary !== false) cancelHold(pointerInput(event));
    },
    onLostPointerCapture: release,
  };
}
