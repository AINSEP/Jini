// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PushToTalkMicButton } from "../PushToTalkMicButton.js";
import { fakeCapture, fakeSource, transcript } from "./fixtures.js";

afterEach(cleanup);
/**
 * @file Renders `PushToTalkMicButton` against fake ports/captures injected through its own
 * `source` prop — the same "useX" DI seam `AssistantDockProps` already uses throughout this
 * app. No real Electron preload, microphone, or `AudioContext` is touched anywhere in this file;
 * the hook's own transition logic is covered separately in
 * `use-push-to-talk.hooks.unit.test.ts`.
 */

describe("PushToTalkMicButton", () => {
  it("renders nothing while the availability probe is in flight", () => {
    const port = fakeSource({ isAvailable: () => new Promise(() => {}) });
    const { container } = render(<PushToTalkMicButton onTranscript={vi.fn()} source={port} />);
    expect(container).toBeEmptyDOMElement();
  });

  // BEHAVIOR CHANGE (deliberate): this component previously rendered NOTHING whenever voice input
  // was unavailable. It now renders a disabled button carrying the reason, because a control that
  // is simply absent reads as a missing feature rather than an unavailable one. The in-flight probe
  // still renders nothing — see `mic-button-view.hooks.ts`.
  it("renders a disabled button carrying the port's own reason when it reports itself unavailable", async () => {
    const port = fakeSource({ isAvailable: vi.fn().mockResolvedValue({ available: false, reason: "unsupported-platform:win32" }) });
    render(<PushToTalkMicButton onTranscript={vi.fn()} source={port} />);

    const button = await screen.findByRole("button", {
      name: "Voice input needs macOS — on-device transcription is not available here.",
    });
    expect(button).toBeDisabled();
    expect(button.className).toContain("jini-push-to-talk--unavailable");
  });

  it("renders the same disabled button in a plain browser tab, saying no source is configured", async () => {
    render(<PushToTalkMicButton onTranscript={vi.fn()} source={null} />);

    const button = await screen.findByRole("button", {
      name: "No voice input source is configured.",
    });
    expect(button).toBeDisabled();
    // Web Speech is NOT wired here on purpose: it uploads audio to a third party, which is the
    // opposite of what the on-device path exists for. A host may explicitly supply a browser source, so the copy is neutral.
    expect(button.className).toContain("jini-push-to-talk--unavailable");
  });

  it("never starts a capture from the unavailable button, even if a click gets through", async () => {
    const capture = fakeCapture();
    render(<PushToTalkMicButton onTranscript={vi.fn()} source={null} />);
    const button = await screen.findByRole("button");

    await act(async () => {
      fireEvent.pointerDown(button);
    });

    expect(capture.start).not.toHaveBeenCalled();
    expect(button).toHaveAttribute("title", "No voice input source is configured.");
  });

  it("renders the mic button once availability is confirmed, not in the recording visual state", async () => {
    render(<PushToTalkMicButton onTranscript={vi.fn()} source={fakeSource()} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button.className).not.toContain("jini-push-to-talk--recording");
  });

  // Owner report, 2026-12-14: the mic drew 2.6px above the "+" and folder icons beside it. The
  // inline svg sat on the text baseline of its span's line box. jsdom has no layout, so this pins
  // the declarations that take the glyph out of inline flow; the measured offset is 0 in Chromium.
  it("centres the mic glyph in its button by keeping the icon out of the text baseline", async () => {
    const css = readFileSync(fileURLToPath(import.meta.url).replace(/__tests__\/[^/]+$/, "push-to-talk-mic-button.css"), "utf8");
    render(<><style>{css}</style><PushToTalkMicButton onTranscript={vi.fn()} source={fakeSource()} /></>);
    const button = await screen.findByRole("button", { name: "Hold to talk" });
    const icon = button.querySelector(".jini-push-to-talk__icon")!;
    const glyph = icon.querySelector("svg")!;

    expect(getComputedStyle(button).alignItems).toBe("center");
    expect(getComputedStyle(button).flexShrink).toBe("0");
    expect(getComputedStyle(icon).display).toBe("flex");
    expect(getComputedStyle(icon).lineHeight).toBe("0");
    expect(getComputedStyle(glyph).display).toBe("block");
    expect(glyph).toHaveAttribute("width", "16");
    expect(glyph).toHaveAttribute("height", "16");
  });

  // The dot is white and mostly outside the red circle, so on a light surface it needs its own edge:
  // without one it reads as a bite out of the button.
  it("rings the recording dot in the recording colour so it shows whole on any surface", async () => {
    const css = readFileSync(fileURLToPath(import.meta.url).replace(/__tests__\/[^/]+$/, "push-to-talk-mic-button.css"), "utf8");
    render(<><style>{css}</style><PushToTalkMicButton onTranscript={vi.fn()} source={fakeSource()} /></>);
    const button = await screen.findByRole("button", { name: "Hold to talk" });
    await act(async () => {
      fireEvent.pointerDown(button);
    });
    const dot = await waitFor(() => button.ownerDocument.querySelector(".jini-push-to-talk__dot")!);

    expect(getComputedStyle(dot).boxShadow).toBe("0 0 0 2px var(--jini-control-recording-bg)");
  });

  it("shows the unmistakable recording state after pointerdown, and clears it after pointerup with the transcript delivered", async () => {
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue(transcript("publish the homepage")) });
    const onTranscript = vi.fn();
    render(<PushToTalkMicButton onTranscript={onTranscript} source={fakeSource({ createCapture: () => capture })} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });

    await act(async () => {
      fireEvent.pointerDown(button);
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByRole("button").className).toContain("jini-push-to-talk--recording");
    expect(screen.getByRole("button", { name: "Recording — release to send" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "assertive");
    expect(screen.getByRole("status")).toHaveTextContent("Recording — release to send");

    await act(async () => {
      fireEvent.pointerUp(screen.getByRole("button"));
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "false"));
    expect(onTranscript).toHaveBeenCalledWith("publish the homepage");
  });

  it.each([
    { key: " ", releaseBy: "keyup" },
    { key: "Enter", releaseBy: "window blur" },
    { key: "Enter", releaseBy: "button blur" },
  ])("holds the focused microphone with $key until $releaseBy", async ({ key, releaseBy }) => {
    const capture = fakeCapture();
    const createCapture = vi.fn(() => capture);
    const onTranscript = vi.fn();
    render(<PushToTalkMicButton onTranscript={onTranscript} source={fakeSource({ createCapture })} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });
    button.focus();
    fireEvent.keyDown(button, { key, ctrlKey: true });
    expect(createCapture).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.keyDown(button, { key });
      fireEvent.keyDown(button, { key, repeat: true });
      fireEvent.keyUp(button, { key: "Escape" });
    });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(createCapture).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (releaseBy === "keyup") fireEvent.keyUp(button, { key });
      else if (releaseBy === "button blur") button.blur();
      else fireEvent.blur(window);
    });
    expect(button).toHaveAttribute("aria-pressed", "false");
    const released = releaseBy === "keyup";
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(released ? 1 : 0);
    expect(capture.cancel).toHaveBeenCalledTimes(released ? 0 : 1);
    if (!released) {
      fireEvent.keyUp(button, { key });
      expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
      expect(onTranscript).not.toHaveBeenCalled();
    }
  });

  it("keeps a key hold that starts before the effects of the render enabling the button have run", async () => {
    const capture = fakeCapture();
    const { container } = render(<PushToTalkMicButton onTranscript={vi.fn()} source={fakeSource({ createCapture: () => capture })} />);
    // A mutation observer runs after React commits the button and before that commit's passive effects.
    await new Promise<void>((resolve) => {
      new MutationObserver((_records, observer) => {
        const button = container.querySelector("button");
        if (button === null) return;
        observer.disconnect();
        fireEvent.keyDown(button, { key: " " });
        resolve();
      }).observe(container, { childList: true });
    });
    await act(async () => {});

    expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(capture.cancel).not.toHaveBeenCalled();
  });

  it("pointerleave stops a recording just like pointerup — a drag off the button never leaves the mic live", async () => {
    const capture = fakeCapture();
    render(<PushToTalkMicButton onTranscript={vi.fn()} source={fakeSource({ createCapture: () => capture })} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });

    await act(async () => {
      fireEvent.pointerDown(button);
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true"));

    await act(async () => {
      // React synthesizes its non-bubbling `onPointerLeave` from the native, bubbling `pointerout`
      // event (the same "over/out pair" delegation it uses for `onMouseLeave`) — dispatching a raw
      // `pointerleave` here would never reach the delegated listener at all.
      fireEvent.pointerOut(screen.getByRole("button"));
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "false"));
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
  });

  it("keepHoldOutside keeps recording when the pointer leaves, and ignores a secondary button", async () => {
    const capture = fakeCapture();
    const createCapture = vi.fn(() => capture);
    render(<PushToTalkMicButton keepHoldOutside onTranscript={vi.fn()} source={fakeSource({ createCapture })} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });
    const pointer = (type: string, mouseButton: number) => {
      const event = new MouseEvent(type, { bubbles: true, button: mouseButton });
      Object.defineProperty(event, "isPrimary", { value: true });
      fireEvent(button, event);
    };

    await act(async () => { pointer("pointerdown", 2); });
    expect(createCapture).not.toHaveBeenCalled();
    await act(async () => { pointer("pointerdown", 0); });
    await waitFor(() => expect(button).toHaveAttribute("aria-pressed", "true"));
    await act(async () => { fireEvent.pointerOut(button); });
    expect(button).toHaveAttribute("aria-pressed", "true");
    await act(async () => { pointer("pointerup", 0); });
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
  });

  it("pointercancel discards a recording — a cancelled pointer (touch scroll, system gesture) never leaves the mic live", async () => {
    const capture = fakeCapture();
    const onTranscript = vi.fn();
    render(<PushToTalkMicButton onTranscript={onTranscript} source={fakeSource({ createCapture: () => capture })} />);
    const button = await screen.findByRole("button", { name: "Hold to talk" });

    await act(async () => {
      fireEvent.pointerDown(button);
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true"));

    await act(async () => {
      fireEvent.pointerCancel(screen.getByRole("button"));
    });
    await waitFor(() => expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "false"));
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  // Owner-directed (2026-09-06): a "Disabled for now" tooltip, independent of whether the button is
  // actually functional — see PushToTalkMicButton.tsx's own header for why `disabled`/`aria-label`
  // are deliberately untouched here.
  describe('"Disabled for now" notice', () => {
    it("shows the notice on hover/keyboard-focus via title, without touching the real accessible name or disabled state", async () => {
      render(<PushToTalkMicButton onTranscript={vi.fn()} source={fakeSource()} notice="Disabled for now" />);
      const button = await screen.findByRole("button", { name: "Hold to talk" });

      expect(button).toHaveAttribute("title", "Disabled for now");
      // The button is still genuinely enabled and clickable — this is copy, not a behavior change.
      expect(button).not.toBeDisabled();
    });

    it("is announced to a screen reader via aria-describedby, not only via the (hover-only) title", async () => {
      render(<PushToTalkMicButton onTranscript={vi.fn()} source={fakeSource()} notice="Disabled for now" />);
      const button = await screen.findByRole("button", { name: "Hold to talk" });

      const describedBy = button.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      const description = document.getElementById(describedBy!);
      expect(description).not.toBeNull();
      expect(description).toHaveTextContent("Disabled for now");
    });

    it("still shows the notice on the unavailable-state button, alongside its own real reason as the accessible name", async () => {
      const port = fakeSource({ isAvailable: vi.fn().mockResolvedValue({ available: false, reason: "unsupported-platform:win32" }) });
      render(<PushToTalkMicButton onTranscript={vi.fn()} source={port} notice="Disabled for now" />);

      const button = await screen.findByRole("button", {
        name: "Voice input needs macOS — on-device transcription is not available here.",
      });
      expect(button).toHaveAttribute("title", "Disabled for now");
      expect(button).toBeDisabled(); // unchanged — this button was already disabled for its own reason
    });
  });
});

it.each(["missing", "timeout"])("shows the %s start reason in the tooltip even with a host notice", async failure => {
  const capture = fakeCapture({ start: () => failure === "timeout"
    ? new Promise<void>(() => {})
    : Promise.reject(new DOMException("device", "NotFoundError")) });
  const source = fakeSource({ createCapture: () => capture });
  render(<PushToTalkMicButton onTranscript={vi.fn()} source={source} notice="Hold to speak" startTimeoutMs={20} />);
  const button = await screen.findByRole("button", { name: "Hold to talk" });
  fireEvent.pointerDown(button);
  const reason = failure === "timeout" ? /The microphone did not open/ : /No microphone was found/;
  await screen.findByRole("button", { name: reason });
  expect(button.getAttribute("title")).toMatch(reason);
  const note = document.querySelector(".jini-push-to-talk__failure");
  expect(note).toHaveTextContent(reason);
  fireEvent.click(note!);
  expect(document.querySelector(".jini-push-to-talk__failure")).toBeNull();
  expect(button).toHaveAccessibleDescription("Hold to speak");
});
