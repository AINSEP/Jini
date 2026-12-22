import type { PointerEvent } from "react";
import type { HoldActions } from "./push-to-talk-session.js";

const POINTER = { trigger: "pointer" };

export interface PointerHoldHandlers {
  onPointerDown(event: PointerEvent<Element>): void;
  onPointerUp(): void;
  onPointerCancel(): void;
  onLostPointerCapture(): void;
}

/** Spread onto a hold-to-talk button: a primary-button hold lasts until release, even off the button. */
export function primaryPointerHoldHandlers({ startHold, endHold, cancelHold }: HoldActions): PointerHoldHandlers {
  const release = () => endHold(POINTER);
  return {
    onPointerDown: (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      // Capture delivers the release here wherever the pointer ends up.
      event.currentTarget.setPointerCapture?.(event.pointerId);
      startHold(POINTER);
    },
    onPointerUp: release,
    onPointerCancel: () => cancelHold(POINTER),
    onLostPointerCapture: release,
  };
}
