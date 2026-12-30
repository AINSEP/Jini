/**
 * @file Pure decision logic for a hold-to-talk gesture on a composer key — no DOM, no timers, no
 * React — so every branch is directly assertable. The host's hook owns the listeners and the
 * timer, and supplies the bound key and the hold duration; this file owns "what should happen".
 *
 * **Why the gesture arms on any draft.** People dictate, let go, then hold again to keep adding, so
 * text already in the box must not switch the gesture off. The first keydown is left alone, so a
 * quick tap types one ordinary space at once, anywhere. Holding a printable key fires OS key
 * repeat, which is suppressed (the `"suppress"` action below), so the only thing a hold ever types
 * is that first keystroke. {@link isOnlyHoldKeystroke} recognizes it, and the host's hook puts
 * the draft and selection back when the hold engages. If anything else changed the text, the
 * person's text is kept and the hold does not engage.
 */

import { SPACE_KEY } from "./space-hold-config.js";

/** Where the gesture currently is. `"armed"` means the timer is running but the mic is not open. */
export type SpaceHoldPhase = "released" | "armed" | "engaged";

/**
 * - `"ignore"` — leave the event entirely alone; the browser types its normal character.
 * - `"arm"` — start the hold timer. Deliberately does NOT suppress this first keystroke (see the
 *   file header): a quick tap must still produce a real, browser-typed character.
 * - `"suppress"` — `preventDefault()` and change nothing. This is the key-repeat case.
 */
export type SpaceHoldKeyDownAction = "ignore" | "arm" | "suppress";

export interface SpaceHoldKeyDownInput {
  /** The key the event reported. */
  key: string;
  /** The key the gesture is bound to, supplied by the host. */
  holdKey: string;
  /** True mid-IME-composition, where the key commits a candidate and is never a gesture. */
  isComposing: boolean;
  phase: SpaceHoldPhase;
  /** No longer consulted: a hold arms whatever the draft holds. Kept so existing callers compile. */
  draft?: string;
}

/**
 * Decides what a hold-key keydown should do.
 *
 * Whether voice input is available at all is NOT an input here: the caller binds no listener when
 * it is unavailable, so there is exactly one source of truth for that and no second copy here to
 * drift from it.
 *
 * @returns See {@link SpaceHoldKeyDownAction}.
 * @complexity Time/space: O(1).
 */
export function resolveSpaceHoldKeyDown(input: SpaceHoldKeyDownInput, _optional = {}): SpaceHoldKeyDownAction {
  if (input.key !== input.holdKey || input.isComposing) return "ignore";
  // Already armed or recording: every further keydown is OS key repeat. Swallow the character so
  // the caret does not march across the box while the user holds.
  if (input.phase !== "released") return "suppress";
  return "arm";
}

export interface HoldKeystrokeInput {
  /** The draft and selection as the first keydown saw them, before the browser inserted anything. */
  before: { value: string; selectionStart: number; selectionEnd: number };
  /** The draft when the hold engages or is abandoned. */
  current: string;
}

/**
 * True when `current` differs from the draft before the keydown only by what that keystroke typed.
 *
 * Three shapes count: nothing (a full `maxlength` field), one space replacing the selection, and the
 * operating system's double-space substitution, which turns the space before the caret into ". ".
 *
 * @complexity Time/space: O(n) in the draft length.
 */
export function isOnlyHoldKeystroke({ before, current }: HoldKeystrokeInput, _optional = {}): boolean {
  const { value, selectionStart, selectionEnd } = before;
  const head = value.slice(0, selectionStart);
  const tail = value.slice(selectionEnd);
  if (current === value || current === head + SPACE_KEY + tail) return true;
  if (selectionStart !== selectionEnd || !head.endsWith(SPACE_KEY)) return false;
  return current === `${head.slice(0, -1)}. ${tail}`;
}

/**
 * - `"ignore"` — not the bound key, or no gesture was in flight.
 * - `"disarm"` — released before the threshold: a quick tap. The character the browser already
 *   typed on keydown stands; nothing is started and nothing is undone.
 * - `"release"` — released after the mic opened: stop recording and transcribe.
 */
export type SpaceHoldKeyUpAction = "ignore" | "disarm" | "release";

/**
 * Decides what a hold-key keyup should do.
 *
 * @complexity Time/space: O(1).
 */
export function resolveSpaceHoldKeyUp({ key, holdKey, phase }: { key: string; holdKey: string; phase: SpaceHoldPhase }, _optional = {}): SpaceHoldKeyUpAction {
  if (key !== holdKey) return "ignore";
  if (phase === "armed") return "disarm";
  return phase === "engaged" ? "release" : "ignore";
}
