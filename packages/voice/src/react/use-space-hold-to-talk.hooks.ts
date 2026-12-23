/**
 * DOM wiring for the scoped hold-space gesture. The rules are pure, while this hook owns the
 * listeners, timer, and microphone cleanup. The default uses Jini's composer classes, since its
 * slot exposes no direct ref to the textarea. Hosts with different markup can supply a resolver.
 *
 * Reading textarea.value rather than a mirrored draft is deliberate: the emptiness gate then
 * agrees with what the operator is looking at. A draft that already contains only whitespace
 * is still a draft and cannot arm a hold. The first Space on an empty draft is allowed to type
 * normally while its hold is armed.
 */
import { useEffect, useRef, type RefObject } from "react";
import { SPACE_HOLD_TO_TALK_MS, SPACE_KEY } from "../core/space-hold-config.js";
import {
  resolveSpaceHoldKeyDown,
  resolveSpaceHoldKeyUp,
  type SpaceHoldPhase,
} from "../core/space-hold-rules.js";
import type { HoldInput } from "./push-to-talk-session.js";

/** Passed to every callback, so a release of Space never ends a hold another control started. */
const SPACE_TRIGGER: HoldInput = { trigger: "space" };

const COMPOSER_ROOT_SELECTOR = ".jini-composer";
const COMPOSER_INPUT_SELECTOR = "textarea.jini-composer-input";

export type ComposerTextareaResolver = (input: { anchor: HTMLElement | null }) => HTMLTextAreaElement | null;

/** Find the owning composer, never some unrelated focused textarea. */
export function findComposerTextarea({ anchor }: { anchor: HTMLElement | null }): HTMLTextAreaElement | null {
  return anchor?.closest(COMPOSER_ROOT_SELECTOR)?.querySelector<HTMLTextAreaElement>(COMPOSER_INPUT_SELECTOR) ?? null;
}

export interface UseSpaceHoldToTalkOptions {
  anchorRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  onEngage: (input?: HoldInput) => void;
  onRelease: (input?: HoldInput) => void;
  /** Supply a cancellation callback when teardown should discard the active hold. */
  onCancel?: ((input?: HoldInput) => void) | undefined;
}

export interface SpaceHoldBindings {
  resolveTextarea?: ComposerTextareaResolver | undefined;
}

type HoldCallbacks = Pick<UseSpaceHoldToTalkOptions, "onEngage" | "onRelease" | "onCancel">;

interface HoldTimer {
  phase(): SpaceHoldPhase;
  arm(): void;
  disarm(): boolean;
}

function createHoldTimer(onEngage: () => boolean): HoldTimer {
  let phase: SpaceHoldPhase = "released";
  let timeout: ReturnType<typeof setTimeout> | undefined;
  return {
    phase: () => phase,
    arm: () => {
      phase = "armed";
      timeout = setTimeout(() => {
        timeout = undefined;
        phase = "engaged";
        // The draft may have changed since the original keydown.
        if (!onEngage()) phase = "released";
      }, SPACE_HOLD_TO_TALK_MS);
    },
    disarm: () => {
      const wasEngaged = phase === "engaged";
      clearTimeout(timeout);
      timeout = undefined;
      phase = "released";
      return wasEngaged;
    },
  };
}

function onHoldKeyDown({ event, timer, textarea }: { event: KeyboardEvent; timer: HoldTimer; textarea: HTMLTextAreaElement }): void {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const action = resolveSpaceHoldKeyDown({
    key: event.key,
    holdKey: SPACE_KEY,
    isComposing: event.isComposing,
    phase: timer.phase(),
    draft: textarea.value,
  });
  if (action === "suppress") event.preventDefault();
  // A repeat from a disarmed gesture is not a new press, even when the draft is empty.
  if (action === "arm" && !event.repeat) timer.arm();
}

function clearHoldSpace(textarea: HTMLTextAreaElement): void {
  // An armed gesture starts on an empty draft. Preserve any other text typed since then.
  if (textarea.value !== SPACE_KEY) return;
  textarea.setRangeText("", 0, 1, "end");
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Keep timer behavior independent from binding and cleanup of the DOM listeners. */
function bindHoldListeners(textarea: HTMLTextAreaElement, getCallbacks: () => HoldCallbacks): (reason?: "replace") => void {
  let composing = false;
  const timer = createHoldTimer(() => {
    if (textarea.value !== "" && textarea.value !== SPACE_KEY) return false;
    clearHoldSpace(textarea);
    getCallbacks().onEngage(SPACE_TRIGGER);
    return true;
  });
  const view = textarea.ownerDocument.defaultView;

  function keyDown(event: KeyboardEvent): void {
    if (!composing) onHoldKeyDown({ event, timer, textarea });
  }
  function keyUp(event: KeyboardEvent): void {
    const action = resolveSpaceHoldKeyUp({ key: event.key, holdKey: SPACE_KEY, phase: timer.phase() });
    if (action === "ignore") return;
    // A quick tap already typed its space on keydown; nothing is started and nothing is undone.
    timer.disarm();
    if (action === "release") getCallbacks().onRelease(SPACE_TRIGGER);
  }
  function blur(): void {
    composing = false;
    // A focus change abandons the pending gesture rather than committing a quick tap.
    if (timer.phase() === "armed") clearHoldSpace(textarea);
    if (timer.disarm()) getCallbacks().onRelease(SPACE_TRIGGER);
  }
  function compositionStart(): void {
    // Composition can claim the key without emitting another keydown.
    composing = true;
    if (timer.disarm()) {
      const { onCancel, onRelease } = getCallbacks();
      (onCancel ?? onRelease)(SPACE_TRIGGER);
    }
  }

  const compositionEnd = () => { composing = false; };
  textarea.addEventListener("compositionend", compositionEnd);
  textarea.addEventListener("keydown", keyDown);
  textarea.addEventListener("keyup", keyUp);
  textarea.addEventListener("blur", blur);
  textarea.addEventListener("compositionstart", compositionStart);
  view?.addEventListener("blur", blur);
  return (reason) => {
    textarea.removeEventListener("compositionend", compositionEnd);
    textarea.removeEventListener("keydown", keyDown);
    textarea.removeEventListener("keyup", keyUp);
    textarea.removeEventListener("blur", blur);
    textarea.removeEventListener("compositionstart", compositionStart);
    view?.removeEventListener("blur", blur);
    if (timer.disarm()) {
      // A replacement keeps the composer alive, so an engaged hold can finish normally.
      const { onRelease, onCancel } = getCallbacks();
      if (reason === "replace") onRelease(SPACE_TRIGGER);
      else (onCancel ?? onRelease)(SPACE_TRIGGER);
    }
  };
}

/** A focus loss releases a hold. Unbinding can cancel it through the host callback. */
export function useSpaceHoldToTalk(
  { anchorRef, enabled, onEngage, onRelease, onCancel }: UseSpaceHoldToTalkOptions,
  { resolveTextarea = findComposerTextarea }: SpaceHoldBindings = {},
): void {
  // Read callbacks at fire time; a rerender doesn't replace the listeners or reset a pending timer.
  const callbacks = useRef({ onEngage, onRelease, onCancel, resolveTextarea });
  const binding = useRef<{ textarea: HTMLTextAreaElement; unbind: ReturnType<typeof bindHoldListeners> } | null>(null);

  useEffect(() => {
    callbacks.current = { onEngage, onRelease, onCancel, resolveTextarea };
    const anchor = anchorRef.current;
    const root = anchor?.closest(COMPOSER_ROOT_SELECTOR) ?? anchor?.parentElement;
    const rebind = () => {
      const textarea = enabled ? callbacks.current.resolveTextarea({ anchor }) : null;
      if ((binding.current?.textarea ?? null) === textarea) return;
      binding.current?.unbind(enabled ? "replace" : undefined);
      binding.current = textarea ? { textarea, unbind: bindHoldListeners(textarea, () => callbacks.current) } : null;
    };
    rebind();
    // The host can replace a textarea without rerendering the component that owns this hook.
    if (!enabled || !root) return;
    const observer = new MutationObserver(rebind);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  });

  useEffect(() => () => {
    binding.current?.unbind();
    binding.current = null;
  }, []);
}
