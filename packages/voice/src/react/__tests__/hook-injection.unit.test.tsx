// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createContext, useContext } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PushToTalkMicButton, type PushToTalkMicButtonProps } from "../PushToTalkMicButton.js";

afterEach(cleanup);

/** Each custom hook is supplied as a prop defaulted to the real hook. */
describe("PushToTalkMicButton hooks", () => {
  const view = { className: "jini-push-to-talk", disabled: false, isRecording: false, label: "Hold to talk", ariaLive: "polite" } as const;
  const talk = { available: true as const, unavailableReason: undefined, indicator: { label: "Hold to talk", ariaLive: "polite" as const, isRecording: false }, startHold: vi.fn(), endHold: vi.fn(), cancelHold: vi.fn() };

  it("renders the injected view and translator and binds the supplied gesture hook", () => {
    const useSpaceHoldToTalkHook = vi.fn();
    render(
      <PushToTalkMicButton
        source={null}
        onTranscript={vi.fn()}
        useTHook={() => (key) => `«${key}»`}
        usePushToTalkHook={() => talk}
        useMicButtonViewHook={() => view}
        useSpaceHoldToTalkHook={useSpaceHoldToTalkHook}
      />,
    );
    expect(screen.getByRole("button", { name: "«Hold to talk»" })).toBeInTheDocument();
    expect(useSpaceHoldToTalkHook).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true, onEngage: talk.startHold, onRelease: talk.endHold, onCancel: talk.cancelHold,
    }), expect.anything());
  });

  it("renders the translator supplied by a provider-backed hook", () => {
    const translation = createContext<ReturnType<NonNullable<PushToTalkMicButtonProps["useTHook"]>>>((key) => key);
    const t = (key: string): string => key === "Hold to talk" ? "Maintenir pour parler" : key;
    function useTranslator() { return useContext(translation); }
    const Provider = translation.Provider;
    render(
      <Provider value={t}>
        <PushToTalkMicButton source={null} onTranscript={vi.fn()} useTHook={useTranslator}
          usePushToTalkHook={() => talk} useMicButtonViewHook={() => view} useSpaceHoldToTalkHook={vi.fn()} />
      </Provider>,
    );
    expect(screen.getByRole("button", { name: "Maintenir pour parler" })).toBeInTheDocument();
  });

  it("calls the injected gesture hook while the probe is hiding the button", () => {
    const useSpaceHoldToTalkHook = vi.fn();
    const { container } = render(
      <PushToTalkMicButton source={null} onTranscript={vi.fn()} usePushToTalkHook={() => ({ ...talk, available: null })}
        useMicButtonViewHook={() => null} useSpaceHoldToTalkHook={useSpaceHoldToTalkHook} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(useSpaceHoldToTalkHook).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }), expect.anything());
  });
});
