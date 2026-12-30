/**
 * @file Performs a Space hold on a textarea the way a keyboard does: keydown, key repeats, keyup.
 * A script's key events type nothing by themselves, so this also inserts the space, and fires
 * `input`, for every keydown that was not prevented.
 */
import { SPACE_HOLD_TO_TALK_MS, SPACE_KEY } from "../core/space-hold-config.js";

export interface SpaceHoldOptions {
  /** How long the key stays down. Make it longer than the host's `holdMs` to engage. */
  holdMs?: number;
  /** Key repeats spread evenly over the hold. */
  repeats?: number;
  /** Replace to drive fake timers. */
  wait?: (ms: number) => Promise<unknown>;
}

function keyDown(textarea: HTMLTextAreaElement, repeat: boolean): void {
  const view = textarea.ownerDocument.defaultView!;
  const event = new view.KeyboardEvent("keydown", { key: SPACE_KEY, code: "Space", repeat, bubbles: true, cancelable: true });
  if (!textarea.dispatchEvent(event)) return;
  textarea.setRangeText(SPACE_KEY, textarea.selectionStart, textarea.selectionEnd, "end");
  textarea.dispatchEvent(new view.Event("input", { bubbles: true }));
}

/** Focuses the textarea, holds Space for `holdMs`, then releases it. */
export async function performSpaceHold(
  { textarea }: { textarea: HTMLTextAreaElement },
  { holdMs = SPACE_HOLD_TO_TALK_MS + 200, repeats = 3, wait = (ms) => new Promise((done) => setTimeout(done, ms)) }: SpaceHoldOptions = {},
): Promise<void> {
  const view = textarea.ownerDocument.defaultView!;
  textarea.focus();
  keyDown(textarea, false);
  for (let sent = 0; sent < repeats; sent += 1) {
    await wait(holdMs / (repeats + 1));
    keyDown(textarea, true);
  }
  await wait(holdMs / (repeats + 1));
  textarea.dispatchEvent(new view.KeyboardEvent("keyup", { key: SPACE_KEY, code: "Space", bubbles: true, cancelable: true }));
}
