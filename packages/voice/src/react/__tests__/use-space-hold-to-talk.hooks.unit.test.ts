// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SPACE_HOLD_TO_TALK_MS } from "../../core/space-hold-config.js";
import { findComposerTextarea, useSpaceHoldToTalk } from "../use-space-hold-to-talk.hooks.js";

/**
 * @file The DOM-wiring half of the hold-space gesture, on a hand-built stand-in for
 * `@jini-ai/chat`'s composer markup. The happy path is proved against the structural composer in
 * `voice-to-composer.integration.test.tsx`; this file covers the paths that one
 * cannot reach — the mic must never stay live after a blur or an unmount, and the gesture must
 * unbind cleanly when voice input is unavailable.
 */

/** Mirrors the two classes `Composer.tsx` puts on its root and its textarea. */
function mountComposerLikeDom(): { anchor: HTMLButtonElement; textarea: HTMLTextAreaElement } {
  const root = document.createElement("div");
  root.className = "jini-composer";
  const textarea = document.createElement("textarea");
  textarea.className = "jini-composer-input";
  const leading = document.createElement("div");
  leading.className = "jini-composer-leading";
  const anchor = document.createElement("button");
  leading.append(anchor);
  root.append(leading, textarea);
  document.body.append(root);
  return { anchor, textarea };
}

function pressSpace(textarea: HTMLTextAreaElement): boolean {
  return textarea.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
}

function releaseSpace(textarea: HTMLTextAreaElement) {
  textarea.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true }));
}

interface HarnessOptions {
  enabled?: boolean;
  anchor: HTMLElement | null;
  onEngage: () => void;
  onRelease: () => void;
  onCancel?: () => void;
  resolveTextarea?: typeof findComposerTextarea;
}

function renderGesture(options: HarnessOptions) {
  const anchorRef = { current: options.anchor };
  return renderHook(() =>
    useSpaceHoldToTalk({
      anchorRef,
      enabled: options.enabled ?? true,
      onEngage: options.onEngage,
      onRelease: options.onRelease,
      onCancel: options.onCancel,
    }, { resolveTextarea: options.resolveTextarea }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("findComposerTextarea", () => {
  it("finds the composer's textarea from any element inside it", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    expect(findComposerTextarea({ anchor })).toBe(textarea);
  });

  it("returns null for a null anchor, and for one outside any composer", () => {
    expect(findComposerTextarea({ anchor: null })).toBeNull();
    const orphan = document.createElement("button");
    document.body.append(orphan);
    expect(findComposerTextarea({ anchor: orphan })).toBeNull();
  });
});

describe("useSpaceHoldToTalk", () => {
  it("removes the space typed by its own keydown, with one input event, and suppresses repeats", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    renderGesture({ anchor, onEngage, onRelease });

    expect(pressSpace(textarea)).toBe(true);
    // jsdom does not perform keydown's native text insertion.
    textarea.value = " ";
    const input = vi.fn();
    textarea.addEventListener("input", input);
    expect(textarea.dispatchEvent(new KeyboardEvent("keydown", { key: " ", repeat: true, cancelable: true }))).toBe(false);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe("");
    expect(input).toHaveBeenCalledTimes(1);
    releaseSpace(textarea);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["at the end", "hello", [5, 5], "hello "],
    ["in the middle", "hello world", [5, 5], "hello  world"],
    ["over a selection", "hello world", [6, 11], "hello  "],
    ["after a space the system turned into a full stop", "hello ", [6, 6], "hello. "],
    ["after existing whitespace", " ", [1, 1], "  "],
    ["when the keystroke typed nothing", "full", [4, 4], "full"],
  ] as const)("engages with text in the box %s and undoes only its own keystroke", (_name, before, [start, end], typed) => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    renderGesture({ anchor, onEngage, onRelease: vi.fn() });
    textarea.value = before;
    textarea.setSelectionRange(start, end);

    expect(pressSpace(textarea)).toBe(true);
    textarea.value = typed;
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));

    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe(before);
    expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([start, end]);
  });

  it.each(["hello x", "hello  world", "hello. "])("keeps %j, typed by someone else, and does not engage", (changed) => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    renderGesture({ anchor, onEngage, onRelease: vi.fn() });
    textarea.value = "hello";
    textarea.setSelectionRange(5, 5);

    pressSpace(textarea);
    textarea.value = changed;
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));

    expect(onEngage).not.toHaveBeenCalled();
    expect(textarea.value).toBe(changed);
  });

  it.each(["textarea", "window"])("undoes only its own space when the %s blurs while armed", (target) => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    renderGesture({ anchor, onEngage, onRelease: vi.fn() });
    textarea.value = "hello world";
    textarea.setSelectionRange(6, 11);

    pressSpace(textarea);
    textarea.value = "hello  ";
    (target === "textarea" ? textarea : window).dispatchEvent(new FocusEvent("blur"));
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));

    expect(textarea.value).toBe("hello world");
    expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([6, 11]);
    expect(onEngage).not.toHaveBeenCalled();
  });

  it("disarms an in-flight hold when IME composition starts", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    renderGesture({ anchor, onEngage, onRelease });

    pressSpace(textarea);
    textarea.dispatchEvent(new CompositionEvent("compositionstart"));
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    expect(onEngage).not.toHaveBeenCalled();

    textarea.dispatchEvent(new CompositionEvent("compositionend"));
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: " ", repeat: true }));
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    releaseSpace(textarea);

    expect(onEngage).not.toHaveBeenCalled();
    expect(onRelease).not.toHaveBeenCalled();
  });

  it("cancels an engaged hold when IME composition starts", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    const onCancel = vi.fn();
    renderGesture({ anchor, onEngage, onRelease, onCancel });

    pressSpace(textarea);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    expect(onEngage).toHaveBeenCalledTimes(1);
    textarea.dispatchEvent(new CompositionEvent("compositionstart"));
    releaseSpace(textarea);

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onRelease).not.toHaveBeenCalled();
  });

  it("binds only to the textarea chosen by the host resolver", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const target = document.createElement("textarea");
    document.body.append(target);
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    const resolveTextarea = vi.fn(() => target);
    renderGesture({ anchor, onEngage, onRelease, resolveTextarea });
    pressSpace(textarea);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    expect(onEngage).not.toHaveBeenCalled();
    pressSpace(target);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    expect(resolveTextarea).toHaveBeenCalledWith({ anchor });
    expect(onEngage).toHaveBeenCalledTimes(1);
    releaseSpace(target);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it("keeps a live Space hold when an inline textarea resolver changes identity", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const anchorRef = { current: anchor };
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = renderHook(() => useSpaceHoldToTalk(
      { anchorRef, enabled: true, onEngage, onRelease, onCancel },
      { resolveTextarea: () => textarea },
    ));

    pressSpace(textarea);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    expect(onEngage).toHaveBeenCalledTimes(1);
    rerender();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onRelease).not.toHaveBeenCalled();
    releaseSpace(textarea);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it.each(["stable", "inline"])("rebinds to a different textarea (%s resolver)", (kind) => {
    const { anchor, textarea } = mountComposerLikeDom();
    const next = document.createElement("textarea");
    document.body.append(next);
    const anchorRef = { current: anchor };
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    const onCancel = vi.fn();
    let current = textarea;
    const resolveCurrent = () => current;
    const { rerender } = renderHook(({ target }) => useSpaceHoldToTalk(
      { anchorRef, enabled: true, onEngage, onRelease, onCancel },
      { resolveTextarea: kind === "stable" ? resolveCurrent : () => target },
    ), { initialProps: { target: textarea } });

    pressSpace(textarea);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    expect(onEngage).toHaveBeenCalledTimes(1);

    current = next;
    rerender({ target: next });
    expect(onCancel).not.toHaveBeenCalled();
    expect(onRelease).toHaveBeenCalledTimes(1);
    releaseSpace(textarea);
    pressSpace(textarea);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    expect(onRelease).toHaveBeenCalledTimes(1);
    expect(onEngage).toHaveBeenCalledTimes(1);

    pressSpace(next);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    expect(onEngage).toHaveBeenCalledTimes(2);
    releaseSpace(next);
    expect(onRelease).toHaveBeenCalledTimes(2);
  });

  it("binds nothing when voice input is unavailable — space stays an ordinary character", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    renderGesture({ anchor, enabled: false, onEngage, onRelease: vi.fn() });

    const notPrevented = pressSpace(textarea);
    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 2);
    });

    expect(notPrevented).toBe(true);
    expect(onEngage).not.toHaveBeenCalled();
  });

  it("does not throw when the anchor is not inside a composer at all", () => {
    const onEngage = vi.fn();
    expect(() => renderGesture({ anchor: null, onEngage, onRelease: vi.fn() })).not.toThrow();
    expect(onEngage).not.toHaveBeenCalled();
  });

  it.each(["ctrlKey", "metaKey", "altKey", "shiftKey", "isComposing"] as const)("leaves %s + Space alone", (flag) => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    renderGesture({ anchor, onEngage, onRelease });
    textarea.focus();
    const event = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true, [flag]: true });
    expect(textarea.dispatchEvent(event)).toBe(true);
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 2));
    expect(event.defaultPrevented).toBe(false);
    expect(onEngage).not.toHaveBeenCalled();
    releaseSpace(textarea);
    expect(onRelease).not.toHaveBeenCalled();
  });

  it.each([false, true])("abandons the hold on window blur (engaged: %s)", (engaged) => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    renderGesture({ anchor, onEngage, onRelease });
    textarea.focus();
    pressSpace(textarea);
    if (engaged) act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
    window.dispatchEvent(new Event("blur"));
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 2));
    expect(onEngage).toHaveBeenCalledTimes(engaged ? 1 : 0);
    expect(onRelease).toHaveBeenCalledTimes(engaged ? 1 : 0);
    releaseSpace(textarea);
    expect(onRelease).toHaveBeenCalledTimes(engaged ? 1 : 0);
  });

  it("releases a live hold when the textarea loses focus — the mic never stays open unattended", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onRelease = vi.fn();
    renderGesture({ anchor, onEngage: vi.fn(), onRelease });

    pressSpace(textarea);
    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS);
    });
    textarea.dispatchEvent(new FocusEvent("blur"));

    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it("does not fire a phantom release when a merely armed hold loses focus", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    renderGesture({ anchor, onEngage, onRelease });

    pressSpace(textarea);
    textarea.value = " ";
    textarea.dispatchEvent(new FocusEvent("blur"));
    // The timer must be dead, not merely ignored: a late engage would open the mic with the
    // composer no longer focused.
    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 2);
    });

    expect(onEngage).not.toHaveBeenCalled();
    expect(onRelease).not.toHaveBeenCalled();
    expect(textarea.value).toBe("");
  });

  it("cancels a live hold on unmount without releasing it to transcription", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onRelease = vi.fn();
    const onCancel = vi.fn();
    const { unmount } = renderGesture({ anchor, onEngage: vi.fn(), onRelease, onCancel });

    pressSpace(textarea);
    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS);
    });
    unmount();

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onRelease).not.toHaveBeenCalled();
  });

  it("stops listening after unmount", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    const { unmount } = renderGesture({ anchor, onEngage, onRelease: vi.fn() });
    unmount();

    pressSpace(textarea);
    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 2);
    });

    expect(onEngage).not.toHaveBeenCalled();
  });

  it("engages once per hold, however many repeats arrive", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    const onRelease = vi.fn();
    renderGesture({ anchor, onEngage, onRelease });

    pressSpace(textarea);
    pressSpace(textarea);
    pressSpace(textarea);
    act(() => {
      vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS);
    });
    releaseSpace(textarea);

    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it("uses the LIVE draft, not the value captured when the listener was bound", () => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    renderGesture({ anchor, onEngage, onRelease: vi.fn() });

    // Superseded expectation, now "restore what they see" instead:
    // Bound while empty, then the operator types. The gesture must now stand down.
    textarea.value = "already writing something";
    expect(pressSpace(textarea)).toBe(true);
    textarea.value = "already writing something ";
    act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));

    expect(onEngage).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe("already writing something");
  });
});

it("releases and rebinds an engaged hold when the textarea is replaced outside React", async () => {
  const { anchor, textarea } = mountComposerLikeDom();
  const onEngage = vi.fn();
  const onRelease = vi.fn();
  const onCancel = vi.fn();
  renderGesture({ anchor, onEngage, onRelease, onCancel });
  pressSpace(textarea);
  act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
  const next = textarea.cloneNode() as HTMLTextAreaElement;
  await act(async () => { textarea.replaceWith(next); });
  expect(onRelease).toHaveBeenCalledTimes(1);
  expect(onCancel).not.toHaveBeenCalled();
  pressSpace(textarea);
  act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
  expect(onEngage).toHaveBeenCalledTimes(1);
  next.dispatchEvent(new CompositionEvent("compositionstart"));
  pressSpace(next);
  act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
  expect(onEngage).toHaveBeenCalledTimes(1);
  next.dispatchEvent(new CompositionEvent("compositionend"));
  pressSpace(next);
  act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
  releaseSpace(next);
  expect(onEngage).toHaveBeenCalledTimes(2);
  expect(onRelease).toHaveBeenCalledTimes(2);
});

it("releases an engaged hold on unmount when no cancellation callback was supplied", () => {
  const { anchor, textarea } = mountComposerLikeDom();
  const onRelease = vi.fn();
  const { unmount } = renderGesture({ anchor, onEngage: vi.fn(), onRelease });
  pressSpace(textarea);
  act(() => vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS));
  unmount();
  expect(onRelease).toHaveBeenCalledTimes(1);
});

it("engages after the host's holdMs, not before", () => {
  const { anchor, textarea } = mountComposerLikeDom();
  const anchorRef = { current: anchor };
  const onEngage = vi.fn();
  renderHook(() => useSpaceHoldToTalk({ anchorRef, enabled: true, onEngage, onRelease: vi.fn() }, { holdMs: 800 }));
  pressSpace(textarea);
  act(() => vi.advanceTimersByTime(799));
  expect(onEngage).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(onEngage).toHaveBeenCalledTimes(1);
});

it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("rejects holdMs %s with a specific error", (holdMs) => {
  const anchorRef = { current: null };
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(() => renderHook(() => useSpaceHoldToTalk(
    { anchorRef, enabled: true, onEngage: vi.fn(), onRelease: vi.fn() }, { holdMs },
  ))).toThrow("holdMs must be a positive, finite number of milliseconds");
  vi.restoreAllMocks();
});

it("waits out a holdMs longer than a browser timer can hold instead of engaging at once", () => {
  const { anchor, textarea } = mountComposerLikeDom();
  const anchorRef = { current: anchor };
  const onEngage = vi.fn();
  const timers = vi.spyOn(globalThis, "setTimeout");
  renderHook(() => useSpaceHoldToTalk({ anchorRef, enabled: true, onEngage, onRelease: vi.fn() }, { holdMs: 1e12 }));
  pressSpace(textarea);
  expect(timers.mock.calls.at(-1)?.[1]).toBe(2 ** 31 - 1);
  timers.mockRestore();
});

describe("another key while a hold is armed", () => {
  it.each([
    ["an arrow key", "ArrowLeft", {}, "abc "],
    ["Backspace over the space just typed", "Backspace", {}, "abc"],
    ["a modifier pressed on its own", "Shift", { shiftKey: true }, "abc "],
  ])("disarms on %s and keeps what was typed", (_name, key, modifiers, left) => {
    const { anchor, textarea } = mountComposerLikeDom();
    const onEngage = vi.fn();
    renderGesture({ anchor, onEngage, onRelease: vi.fn() });
    textarea.value = "abc";
    pressSpace(textarea);
    textarea.value = "abc ";
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
    textarea.value = left;
    act(() => { vi.advanceTimersByTime(SPACE_HOLD_TO_TALK_MS * 2); });
    expect(onEngage).not.toHaveBeenCalled();
    expect(textarea.value).toBe(left);
  });
});
