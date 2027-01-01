// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { voiceCaptureFailureCopy } from "../../index.js";
import { VoiceCaptureError } from "../../browser/index.js";
import { microphoneFailure } from "../index.js";
import { usePushToTalk } from "../use-push-to-talk.hooks.js";
import type { TranscriptionAvailability, TranscriptionResult } from "../../contracts/speech-transcription.js";
import type { PushToTalkCapture, VoiceInputSource } from "../../contracts/capture.js";
import { deferred, fakeCapture, fakeSource, transcript } from "./fixtures.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * @file Tests usePushToTalk's orchestration against fake source and capture ports. No real microphone,
 * AudioContext or Electron IPC is touched. Pending promises simulate permission and recognition.
 */
async function ready(capture: PushToTalkCapture, source = fakeSource({ createCapture: vi.fn(() => capture) })) {
  const onTranscript = vi.fn();
  const hook = renderHook(({ selected }: { selected: VoiceInputSource | null }) =>
    usePushToTalk({ source: selected, onTranscript }), { initialProps: { selected: source } });
  await waitFor(() => expect(hook.result.current.available).toBe(true));
  return { ...hook, source, onTranscript };
}

describe("usePushToTalk availability", () => {
  it("needs an explicit source even when the window has a legacy bridge", () => {
    const isAvailable = vi.fn();
    vi.stubGlobal("hostVoice", { isAvailable });
    try {
      const { result } = renderHook(() => usePushToTalk({ source: null, onTranscript: vi.fn() }));
      expect(result.current.available).toBe(false);
      expect(result.current.unavailableReason).toBe("No voice input source is configured.");
      act(result.current.startHold);
      expect(isAvailable).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["resolve", "reject"] as const)("ignores a replaced source's late probe %s", async (outcome) => {
    const pending = deferred<TranscriptionAvailability>();
    const old = fakeSource({ isAvailable: () => pending.promise });
    const next = fakeSource();
    const { result, rerender } = renderHook(({ selected }) =>
      usePushToTalk({ source: selected, onTranscript: vi.fn() }), { initialProps: { selected: old } });
    expect(result.current.available).toBeNull();
    expect(result.current.unavailableReason).toBeUndefined();
    rerender({ selected: next });
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => {
      if (outcome === "resolve") pending.resolve({ available: false, reason: "on-device-recognition-unavailable" });
      else pending.reject(new Error("old bridge closed"));
      await pending.promise.catch(() => {});
    });
    expect(result.current.available).toBe(true);
    expect(result.current.unavailableReason).toBeUndefined();
    expect(next.isAvailable).toHaveBeenCalledTimes(1);
  });

  it("reports the source's unavailability without losing its actionable reason", async () => {
    const selected = fakeSource({ isAvailable: vi.fn().mockResolvedValue({ available: false, reason: "on-device-recognition-unavailable" }) });
    const { result } = renderHook(() => usePushToTalk({ source: selected, onTranscript: vi.fn() }));
    await waitFor(() => expect(result.current.available).toBe(false));
    expect(result.current.unavailableReason).toBe(
      "macOS on-device dictation is not installed. Turn it on in System Settings › Keyboard › Dictation.",
    );
    act(result.current.startHold);
    expect(selected.createCapture).not.toHaveBeenCalled();
  });

  it("gives a safe disabled reason when the availability probe rejects", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const selected = fakeSource({ isAvailable: vi.fn().mockRejectedValue(new Error("IPC channel closed")) });
    const { result } = renderHook(() => usePushToTalk({ source: selected, onTranscript: vi.fn() }));
    await waitFor(() => expect(result.current.available).toBe(false));
    expect(result.current.unavailableReason).toBe("Could not check voice input availability. Reopen the voice controls to try again.");
    expect(logged).toHaveBeenCalledWith("[voice] Could not check voice input availability", { failureClass: "Error" });
  });
});

describe("usePushToTalk recording lifecycle", () => {
  it("exports both failure copy mappers for host-owned voice controls", () => {
    expect(voiceCaptureFailureCopy(new VoiceCaptureError("empty-recording"))).toBe(
      "No audio was captured. Hold the microphone button while speaking.",
    );
    expect(voiceCaptureFailureCopy({ code: "toString", message: "private detail" })).toBeUndefined();
    expect(microphoneFailure(new DOMException("private detail", "NotFoundError"))).toBe(
      "No microphone was found. Connect a microphone and try again.",
    );
  });

  it("shows unsupported-browser copy when capture cannot start", async () => {
    const capture = fakeCapture({ start: vi.fn().mockRejectedValue(new VoiceCaptureError("capture-unavailable")) });
    const { result, onTranscript } = await ready(capture);
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.label).toBe(
      "This browser does not support microphone recording.",
    ));
    expect(result.current.indicator.isRecording).toBe(false);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("shows fixed size-limit copy for an oversized recording", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockRejectedValue({
      code: "recording-too-large", message: "private details from the host",
    }) });
    const { result, onTranscript } = await ready(capture);
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(result.current.endHold);
    await waitFor(() => expect(result.current.indicator.label).toBe(
      "The microphone recording is too large. Try a shorter recording.",
    ));
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("ignores double starts both before React renders and while recording", async () => {
    const start = deferred<void>();
    const capture = fakeCapture({ start: vi.fn(() => start.promise), stopAndTranscribe: vi.fn().mockResolvedValue(transcript("one recording")) });
    const { result, source, onTranscript } = await ready(capture);
    const { startHold } = result.current;
    act(() => { startHold(); startHold(); });
    expect(source.createCapture).toHaveBeenCalledTimes(1);
    expect(capture.start).toHaveBeenCalledTimes(1);
    await act(async () => { start.resolve(undefined); await start.promise; });
    expect(result.current.indicator.isRecording).toBe(true);
    act(startHold);
    expect(source.createCapture).toHaveBeenCalledTimes(1);
    act(() => { result.current.endHold(); result.current.endHold(); });
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("one recording"));
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
  });

  // Releasing during the permission prompt used to leave the mic live when permission finally
  // resolved. Keeping start pending ensures release hits precisely that race window.
  it.each(["grant", "deny"] as const)("discards a release before the permission decision (%s)", async (outcome) => {
    const start = deferred<void>();
    const capture = fakeCapture({ start: vi.fn(() => start.promise) });
    const { result, onTranscript } = await ready(capture);
    act(() => { result.current.startHold(); result.current.endHold(); });
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (outcome === "grant") start.resolve(undefined);
      else start.reject(new Error("Permission prompt dismissed"));
      await start.promise.catch(() => {});
    });
    expect(result.current.indicator.label).toBe("Hold to talk");
    expect(result.current.indicator.isRecording).toBe(false);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("lets the next hold proceed even when discarding the old capture fails", async () => {
    const start = deferred<void>();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const discarded = fakeCapture({
      start: () => start.promise,
      cancel: vi.fn().mockRejectedValue(new Error("discard failed")),
    });
    const next = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue(transcript("next hold")) });
    const source = fakeSource({ createCapture: vi.fn(() => next).mockReturnValueOnce(discarded) });
    const { result, onTranscript } = await ready(discarded, source);
    act(() => { result.current.startHold(); result.current.endHold(); });
    await act(async () => { start.resolve(undefined); await start.promise; });
    expect(discarded.cancel).toHaveBeenCalledTimes(1);
    expect(discarded.stopAndTranscribe).not.toHaveBeenCalled();
    expect(result.current.indicator.label).toBe("Hold to talk");
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(result.current.endHold);
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("next hold"));
    expect(onTranscript).toHaveBeenCalledTimes(1);
  });

  it("delivers the original non-empty text and does not insert a whitespace transcript", async () => {
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue(transcript("  publish the homepage  ")) });
    const empty = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue(transcript("   ")) });
    const source = fakeSource({ createCapture: vi.fn(() => empty).mockReturnValueOnce(capture) });
    const { result, onTranscript } = await ready(capture, source);
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(result.current.endHold);
    await waitFor(() => expect(result.current.indicator.label).toBe("Hold to talk"));
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("  publish the homepage  ");
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(result.current.endHold);
    await waitFor(() => expect(result.current.indicator.label).toBe("Hold to talk"));
    expect(onTranscript).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["NotAllowedError", "permission-denied", "[voice] Could not open the microphone: permission denied"],
    ["NotReadableError", "open-failed", "[voice] Could not open the microphone"],
  ])("logs a %s without its message and reports %s", async (name, micFailure, line) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const capture = fakeCapture({ start: vi.fn().mockRejectedValue(new DOMException("private system message", name)) });
    const { result } = await ready(capture);
    act(result.current.startHold);
    await waitFor(() => expect(result.current.micFailure).toBe(micFailure));
    expect(logged).toHaveBeenCalledWith(line, { failureClass: expect.any(String) });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("private system message");
  });

  it("shows a safe mic-denial indicator and can retry", async () => {
    const denied = fakeCapture({ start: vi.fn().mockRejectedValue(new DOMException("private system message", "NotAllowedError")) });
    const next = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue(transcript("retry worked")) });
    const source = fakeSource({ createCapture: vi.fn(() => next).mockReturnValueOnce(denied) });
    const { result, onTranscript } = await ready(denied, source);
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.label).toBe("Microphone access was denied. Allow microphone access and try again."));
    expect(result.current.indicator.isRecording).toBe(false);
    expect(result.current.indicator.ariaLive).toBe("assertive");
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(result.current.endHold);
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("retry worked"));
  });

  it("redacts host errors on transcription failure, with no insertion", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const capture = fakeCapture({ stopAndTranscribe: vi.fn().mockRejectedValue(new Error("private bridge diagnostics")) });
    const { result, onTranscript } = await ready(capture);
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(result.current.endHold);
    await waitFor(() => expect(result.current.indicator.label).toBe("The recording could not be transcribed. Try recording again."));
    expect(logged).toHaveBeenCalledWith("[voice] Could not transcribe voice recording", { failureClass: "Error" });
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("ignores release with no matching hold", async () => {
    const capture = fakeCapture();
    const { result } = await ready(capture);
    act(result.current.endHold);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(result.current.indicator.isRecording).toBe(false);
  });
});

describe("usePushToTalk cancellation", () => {
  it.each(["recording", "requesting-mic"] as const)("discards on unmount from %s and only reports a safe cleanup failure", async (phase) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const permission = deferred<void>();
    const capture = fakeCapture({
      start: () => phase === "recording" ? Promise.resolve() : permission.promise,
      cancel: vi.fn().mockRejectedValue(new Error("private cleanup path")),
    });
    const { result, unmount, onTranscript } = await ready(capture);
    act(result.current.startHold);
    if (phase === "recording") await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    else expect(result.current.indicator.label).toBe("Requesting microphone…");
    unmount();
    await act(async () => { permission.resolve(undefined); await permission.promise; });
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith("[voice] Could not discard voice capture", { failureClass: "Error" });
  });

  it("discards a recording on cancellation and lets a new hold start", async () => {
    const capture = fakeCapture();
    const nextCapture = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue(transcript("new hold")) });
    const source = fakeSource({ createCapture: vi.fn(() => nextCapture).mockReturnValueOnce(capture) });
    const { result, onTranscript } = await ready(capture, source);
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(result.current.cancelHold);
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(capture.stopAndTranscribe).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(result.current.endHold);
    await waitFor(() => expect(onTranscript).toHaveBeenCalledExactlyOnceWith("new hold"));
  });

  it.each(["unmount", "replace"] as const)("ignores a transcript completing after %s", async (scenario) => {
    const pendingTranscript = deferred<TranscriptionResult>();
    const capture = fakeCapture({ stopAndTranscribe: vi.fn(() => pendingTranscript.promise) });
    const { result, rerender, unmount, onTranscript } = await ready(capture);
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    act(result.current.endHold);
    expect(capture.stopAndTranscribe).toHaveBeenCalledTimes(1);
    if (scenario === "unmount") unmount();
    else rerender({ selected: fakeSource() });
    await act(async () => { pendingTranscript.resolve(transcript("obsolete")); await pendingTranscript.promise; });
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("discarding a replaced start cannot touch the next source's active capture", async () => {
    const permission = deferred<void>();
    const old = fakeCapture({ start: () => permission.promise });
    const next = fakeCapture({ stopAndTranscribe: vi.fn().mockResolvedValue(transcript("current source")) });
    const { result, rerender, onTranscript } = await ready(old);
    act(result.current.startHold);
    rerender({ selected: fakeSource({ createCapture: () => next }) });
    await waitFor(() => expect(result.current.available).toBe(true));
    act(result.current.startHold);
    await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
    await act(async () => { permission.resolve(undefined); await permission.promise; });
    expect(old.cancel).toHaveBeenCalledTimes(1);
    expect(old.stopAndTranscribe).not.toHaveBeenCalled();
    expect(next.cancel).not.toHaveBeenCalled();
    act(result.current.endHold);
    await waitFor(() => expect(onTranscript).toHaveBeenCalledExactlyOnceWith("current source"));
  });
});

it("ignores the retired probe after StrictMode replays the mount", async () => {
  const first = deferred<TranscriptionAvailability>();
  const source = fakeSource({ isAvailable: vi.fn().mockResolvedValue({ available: true }).mockReturnValueOnce(first.promise) });
  const { result } = renderHook(() => usePushToTalk({ source, onTranscript: vi.fn() }), {
    reactStrictMode: true,
  });
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(async () => { first.resolve({ available: false }); await first.promise; });
  expect(source.isAvailable).toHaveBeenCalledTimes(2);
  expect(result.current.available).toBe(true);
});

it("delivers to the latest committed transcript callback without restarting the source", async () => {
  const pending = deferred<TranscriptionResult>();
  const capture = fakeCapture({ stopAndTranscribe: () => pending.promise });
  const source = fakeSource({ createCapture: () => capture });
  const first = vi.fn();
  const second = vi.fn();
  const { result, rerender } = renderHook(({ onTranscript }) => usePushToTalk({ source, onTranscript }), {
    initialProps: { onTranscript: first },
  });
  await waitFor(() => expect(result.current.available).toBe(true));
  act(result.current.startHold);
  await waitFor(() => expect(result.current.indicator.isRecording).toBe(true));
  act(result.current.endHold);
  rerender({ onTranscript: second });
  await act(async () => { pending.resolve(transcript("current composer")); await pending.promise; });
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledExactlyOnceWith("current composer");
  expect(source.isAvailable).toHaveBeenCalledTimes(1);
});

it("accepts a new hold before the released hold receives mic permission", async () => {
  const grant = deferred<void>();
  const old = fakeCapture({ start: () => grant.promise });
  const next = fakeCapture({ stopAndTranscribe: async () => transcript("new hold") });
  const source = fakeSource({ createCapture: vi.fn(() => next).mockReturnValueOnce(old) });
  const { result, onTranscript } = await ready(old, source);
  act(() => {
    expect(result.current.startHold()).toBe(true);
    expect(result.current.startHold()).toBe(false);
    result.current.endHold();
    expect(result.current.startHold()).toBe(true);
  });
  await act(async () => { grant.resolve(undefined); await grant.promise; });
  expect(result.current.indicator.isRecording).toBe(true);
  await act(async () => result.current.endHold());
  expect(old.cancel).toHaveBeenCalledTimes(1);
  expect(old.stopAndTranscribe).not.toHaveBeenCalled();
  expect(onTranscript).toHaveBeenCalledExactlyOnceWith("new hold");
});

it("times out transcription, accepts a retry, and ignores the late result", async () => {
  const pending = deferred<TranscriptionResult>();
  const old = fakeCapture({ stopAndTranscribe: () => pending.promise });
  const next = fakeCapture({ stopAndTranscribe: async () => transcript("retry") });
  const source = fakeSource({ createCapture: vi.fn(() => next).mockReturnValueOnce(old) });
  const { result, onTranscript } = await ready(old, source);
  vi.useFakeTimers();
  await act(async () => { expect(result.current.startHold()).toBe(true); });
  act(result.current.endHold);
  await act(async () => vi.advanceTimersByTimeAsync(50_000));
  expect(result.current.indicator.label).toBe("Transcription timed out. Try again.");
  expect(old.cancel).toHaveBeenCalledTimes(1);
  await act(async () => { expect(result.current.startHold()).toBe(true); });
  await act(async () => result.current.endHold());
  await act(async () => { pending.resolve(transcript("old")); await pending.promise; });
  expect(onTranscript).toHaveBeenCalledExactlyOnceWith("retry");
});

it("shows the incident reference while keeping wrapped transcription details private", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const capture = fakeCapture({ stopAndTranscribe: async () => { throw new Error("private details (ERR-A123-B234-C345-D456)"); } });
  const { result } = await ready(capture);
  await act(async () => { expect(result.current.startHold()).toBe(true); });
  await act(async () => result.current.endHold());
  expect(result.current.indicator.label).toBe(
    "The recording could not be transcribed. Try recording again. (error ERR-A123-B234-C345-D456)",
  );
});

describe("usePushToTalk and a source that changes while shown", () => {
  it("follows the source's readiness", async () => {
    let listener: (() => void) | undefined;
    const unsubscribe = vi.fn();
    let available = false;
    const source: VoiceInputSource = {
      ...fakeSource(),
      isAvailable: async () => ({ available, ...(available ? {} : { reason: "browser-language-pack-downloading" }) }),
      readiness: { getState: () => ({ status: "downloading" }), subscribe: (next) => { listener = () => next({ status: "ready" }); return unsubscribe; } },
    };
    const hook = renderHook(() => usePushToTalk({ source, onTranscript: vi.fn() }));
    await waitFor(() => expect(hook.result.current.unavailableReason).toBe("The browser's on-device language pack is downloading."));
    available = true;
    await act(async () => listener!());
    expect(hook.result.current.available).toBe(true);
    hook.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("keeps the words and says recording stopped when a capture cannot go on", async () => {
    let interrupt!: (failure: Error) => void;
    const capture: PushToTalkCapture = {
      start: async (options = {}) => { interrupt = options.onInterrupted!; },
      stopAndTranscribe: async () => ({ text: "words so far", elapsedMs: 1 }),
      cancel: async () => {},
    };
    const { result, onTranscript } = await ready(capture);
    await act(async () => { result.current.startHold(); });
    await act(async () => interrupt(new VoiceCaptureError("dictation-interrupted")));
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("words so far");
    expect(result.current.indicator.label).toBe("Dictation stopped early. The words heard so far were kept.");
    expect(result.current.indicator.isRecording).toBe(false);
  });
});

it("waits longer for the transcript of a longer recording", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const capture = fakeCapture({ stopAndTranscribe: vi.fn(() => new Promise<TranscriptionResult>(() => {})) });
  const source: VoiceInputSource = fakeSource({ createCapture: vi.fn(() => capture) });
  const hook = renderHook(() => usePushToTalk({ source, onTranscript: vi.fn() }));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  await act(async () => { hook.result.current.startHold(); });
  await act(async () => vi.advanceTimersByTimeAsync(40_000));
  await act(async () => { hook.result.current.endHold(); });
  await act(async () => vi.advanceTimersByTimeAsync(89_000));
  expect(hook.result.current.indicator.label).toBe("Transcribing…");
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(hook.result.current.indicator.label).toBe("Transcribing…");
  // A long recording can still receive recognition progress during the final interval.
  await act(async () => vi.advanceTimersByTimeAsync(29_999));
  expect(hook.result.current.indicator.label).toBe("Transcribing…");
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(hook.result.current.indicator.label).toBe("Transcription timed out. Try again.");
});
