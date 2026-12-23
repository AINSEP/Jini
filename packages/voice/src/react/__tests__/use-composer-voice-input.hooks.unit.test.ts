// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useComposerVoiceInput, type ComposerTextHandle } from "../use-composer-voice-input.hooks.js";

describe("useComposerVoiceInput", () => {
  it("delivers a transcript as dictation, not as inserted text", () => {
    const handle = { insertText: vi.fn(), insertDictation: vi.fn() };
    const { result } = renderHook(() => useComposerVoiceInput());
    result.current.composerHandle.current = handle;
    result.current.insertTranscript("spoken");
    expect(handle.insertDictation).toHaveBeenCalledWith("spoken");
    expect(handle.insertText).not.toHaveBeenCalled();
  });

  it("falls back to insertText for a composer without a dictation insert", () => {
    const handle: ComposerTextHandle = { insertText: vi.fn() };
    const { result } = renderHook(() => useComposerVoiceInput());
    result.current.composerHandle.current = handle;
    result.current.insertTranscript("spoken");
    expect(handle.insertText).toHaveBeenCalledWith("spoken");
  });
});
