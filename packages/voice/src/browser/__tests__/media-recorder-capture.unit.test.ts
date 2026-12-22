import { afterEach, describe, expect, it, vi } from "vitest";
import type { EncodedAudioTranscriptionRequest } from "../../contracts/speech-transcription.js";
import { describePushToTalkIndicator } from "../../core/push-to-talk-state.js";
import { createPushToTalkSession } from "../../react/push-to-talk-session.js";
import { createMediaRecorderCapture, createMediaRecorderVoiceSource } from "../media-recorder-capture.js";

class FakeRecorder {
  static instance: FakeRecorder;
  state: RecordingState = "inactive";
  mimeType = "audio/mp4";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  finalChunk = new Blob();

  constructor() {
    FakeRecorder.instance = this;
  }

  start = vi.fn(() => { this.state = "recording"; });
  stop = vi.fn(() => {
    this.state = "inactive";
    queueMicrotask(() => {
      this.ondataavailable?.({ data: this.finalChunk });
      this.onstop?.();
    });
  });

  push(data: Blob): void {
    this.ondataavailable?.({ data });
  }
}

function setup() {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  const stream = { getTracks: () => tracks };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  const transcribe = vi.fn(async (_request: EncodedAudioTranscriptionRequest) => {
    for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    return { text: "clip", elapsedMs: 12 };
  });
  return { getUserMedia, stream, tracks, transcriber: { transcribe } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("encoded microphone capture", () => {
  it("feature-detects recording and never probes the microphone for availability", async () => {
    const f = setup();
    const source = createMediaRecorderVoiceSource(f.transcriber);
    await expect(source.isAvailable()).resolves.toEqual({ available: true });
    vi.stubGlobal("MediaRecorder", undefined);
    await expect(source.isAvailable()).resolves.toEqual({ available: false, reason: "capture-unavailable" });
    expect(f.getUserMedia).not.toHaveBeenCalled();
    expect(f.transcriber.transcribe).not.toHaveBeenCalled();
  });

  it("records with the first supported preferred format and the requested bitrate", async () => {
    const f = setup();
    const built = vi.fn();
    vi.stubGlobal("MediaRecorder", class extends FakeRecorder {
      static isTypeSupported = (type: string) => type !== "audio/flac";
      constructor(_stream?: unknown, options?: MediaRecorderOptions) {
        super();
        built(options);
      }
    });
    const source = createMediaRecorderVoiceSource(f.transcriber, {
      mimeTypes: ["audio/flac", "audio/webm;codecs=opus", "audio/mp4"],
      audioBitsPerSecond: 32_000,
    });

    await source.createCapture().start();

    expect(built).toHaveBeenCalledExactlyOnceWith({ mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 32_000 });
    expect(() => createMediaRecorderVoiceSource(f.transcriber, { audioBitsPerSecond: 0 })).toThrow("positive whole-number");
  });

  it("sends chunk bytes in order, including the stop event's tail, with the actual clip MIME", async () => {
    const f = setup();
    const capture = createMediaRecorderCapture(f.transcriber);
    await capture.start();
    const recorder = FakeRecorder.instance;
    const mimeType = "audio/webm;codecs=opus";
    recorder.push(new Blob([new Uint8Array([7, 8])], { type: mimeType }));
    recorder.finalChunk = new Blob([new Uint8Array([9])], { type: mimeType });
    await expect(capture.stopAndTranscribe()).resolves.toEqual({ text: "clip", elapsedMs: 12 });

    expect(f.getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: true });
    expect(f.transcriber.transcribe).toHaveBeenCalledExactlyOnceWith({ bytes: new Uint8Array([7, 8, 9]), mimeType });
    expect(recorder.ondataavailable).toBeNull();
  });

  it("reports a second stop as already stopped both during and after transcription", async () => {
    const f = setup();
    const capture = createMediaRecorderCapture(f.transcriber);
    await capture.start();
    FakeRecorder.instance.finalChunk = new Blob(["clip"]);
    const first = capture.stopAndTranscribe();
    const failure = {
      code: "capture-already-stopped",
      message: "This microphone recording has already stopped. Start a new recording.",
    };

    await expect(capture.stopAndTranscribe()).rejects.toMatchObject(failure);
    await expect(first).resolves.toEqual({ text: "clip", elapsedMs: 12 });
    await expect(capture.stopAndTranscribe()).rejects.toMatchObject(failure);
    expect(f.transcriber.transcribe).toHaveBeenCalledTimes(1);
  });

  it("refuses an empty clip without calling the host transcriber", async () => {
    const f = setup();
    const capture = createMediaRecorderCapture(f.transcriber);
    await capture.start();
    await expect(capture.stopAndTranscribe()).rejects.toMatchObject({ code: "empty-recording" });
    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(f.transcriber.transcribe).not.toHaveBeenCalled();
  });

  it("releases the microphone as soon as the cumulative clip exceeds the size limit", async () => {
    const f = setup();
    const capture = createMediaRecorderCapture(f.transcriber, { maxBytes: 3 });
    await capture.start();
    const recorder = FakeRecorder.instance;
    recorder.push(new Blob(["ab"], { type: "audio/webm" }));
    recorder.push(new Blob(["cd"], { type: "audio/webm" }));

    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(recorder.stop).toHaveBeenCalledTimes(1);
    await expect(capture.stopAndTranscribe()).rejects.toMatchObject({ code: "recording-too-large" });
    expect(f.transcriber.transcribe).not.toHaveBeenCalled();
  });

  it("counts the final recorder event toward the clip size limit", async () => {
    const f = setup();
    const capture = createMediaRecorderCapture(f.transcriber, { maxBytes: 3 });
    await capture.start();
    FakeRecorder.instance.push(new Blob(["ab"]));
    FakeRecorder.instance.finalChunk = new Blob(["cd"]);

    await expect(capture.stopAndTranscribe()).rejects.toMatchObject({ code: "recording-too-large" });
    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(f.transcriber.transcribe).not.toHaveBeenCalled();
  });

  it("bounds the recording duration without requesting transcription until release", async () => {
    vi.useFakeTimers();
    const f = setup();
    const capture = createMediaRecorderCapture(f.transcriber, { maxDurationMs: 50 });
    await capture.start();
    FakeRecorder.instance.finalChunk = new Blob(["ok"]);

    await vi.advanceTimersByTimeAsync(50);

    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(FakeRecorder.instance.stop).toHaveBeenCalledTimes(1);
    expect(f.transcriber.transcribe).not.toHaveBeenCalled();
    await expect(capture.stopAndTranscribe()).resolves.toEqual({ text: "clip", elapsedMs: 12 });
    expect(f.transcriber.transcribe).toHaveBeenCalledExactlyOnceWith({ bytes: new Uint8Array([111, 107]), mimeType: "audio/mp4" });
  });

  it("replaces the recording indicator with transcribing at the limit without a release gesture", async () => {
    vi.useFakeTimers();
    const f = setup();
    const indicators: string[] = [];
    const deliver = vi.fn();
    const session = createPushToTalkSession({
      source: createMediaRecorderVoiceSource(f.transcriber, { maxDurationMs: 50 }),
      publish: ({ state }) => { indicators.push(describePushToTalkIndicator(state).label); },
      deliver,
    });
    await session.probe();
    session.startHold();
    await vi.advanceTimersByTimeAsync(49);
    expect(indicators.at(-1)).toBe("Recording — release to send");
    FakeRecorder.instance.finalChunk = new Blob(["clip"]);

    await vi.advanceTimersByTimeAsync(1);

    expect(indicators.slice(-3)).toEqual(["Recording — release to send", "Transcribing…", "Hold to talk"]);
    expect(FakeRecorder.instance.stop).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledExactlyOnceWith("clip");
    session.endHold();
    expect(f.transcriber.transcribe).toHaveBeenCalledTimes(1);
  });

  it("releases tracks after a recorder error even if the user has not released", async () => {
    const f = setup();
    const capture = createMediaRecorderCapture(f.transcriber);
    await capture.start();
    FakeRecorder.instance.onerror?.(new Event("error"));

    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(FakeRecorder.instance.stop).toHaveBeenCalledTimes(1);
    await expect(capture.stopAndTranscribe()).rejects.toMatchObject({ code: "recording-failed" });
    expect(f.transcriber.transcribe).not.toHaveBeenCalled();
  });

  it("releases tracks if the recorder cannot be constructed", async () => {
    const f = setup();
    vi.stubGlobal("MediaRecorder", class {
      constructor() {
        throw new Error("could not construct");
      }
    });
    const capture = createMediaRecorderCapture(f.transcriber);
    await expect(capture.start()).rejects.toMatchObject({ code: "recording-failed" });
    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(f.transcriber.transcribe).not.toHaveBeenCalled();
  });

  it("stops a late stream after cancelling while waiting for microphone permission", async () => {
    const f = setup();
    let grant!: (stream: typeof f.stream) => void;
    f.getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
    const capture = createMediaRecorderCapture(f.transcriber);
    const pending = capture.start();

    await capture.cancel();
    grant(f.stream);
    await pending;

    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(f.transcriber.transcribe).not.toHaveBeenCalled();
  });

  it("cancels recording and discards the final data even if stop was already requested", async () => {
    const f = setup();
    const capture = createMediaRecorderCapture(f.transcriber);
    await capture.start();
    FakeRecorder.instance.finalChunk = new Blob(["clip"]);

    const result = capture.stopAndTranscribe();
    await capture.cancel();

    await expect(result).rejects.toMatchObject({ code: "capture-cancelled" });
    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(f.transcriber.transcribe).not.toHaveBeenCalled();
  });
});
