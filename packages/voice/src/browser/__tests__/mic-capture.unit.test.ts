import { afterEach, describe, expect, it, vi } from "vitest";
import type { PushToTalkStatus } from "../../core/push-to-talk-state.js";
import { createPushToTalkSession } from "../../react/push-to-talk-session.js";
import { createMicPushToTalkCapture, createPcmVoiceSource } from "../pcm-capture.js";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function setup(failSetup = false, rejectTranscription = false) {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  const stream = { getTracks: () => tracks };
  const processor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null as ((event: any) => void) | null };
  const source = { connect: vi.fn() };
  const context = {
    sampleRate: 48000, destination: {},
    createMediaStreamSource: vi.fn(() => source),
    createScriptProcessor: vi.fn(() => {
      if (failSetup) throw new Error("audio setup failed");
      return processor;
    }),
    close: vi.fn(async () => {}),
  };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("AudioContext", class { constructor() { return context; } });
  const transcribe = vi.fn(async ({ samples, sampleRate }: { samples: Float32Array | number[]; sampleRate: number }, _options = {}) => {
    for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
    if (rejectTranscription) throw new Error("transcription failed");
    return { text: "hello", elapsedMs: 1 };
  });
  const capture = createMicPushToTalkCapture({ isAvailable: async () => ({ available: true }), transcribe });
  return { capture, tracks, context, processor, source, stream, getUserMedia, transcribe };
}

describe("real microphone capture with Web Audio boundary fakes", () => {
  it("preserves microphone permission errors before any audio resources exist", async () => {
    const f = setup();
    f.getUserMedia.mockRejectedValueOnce(new Error("microphone permission denied"));
    await expect(f.capture.start()).rejects.toThrow("microphone permission denied");
    expect(f.context.createMediaStreamSource).not.toHaveBeenCalled();
    expect(f.processor.disconnect).not.toHaveBeenCalled();
    expect(f.context.close).not.toHaveBeenCalled();
    for (const track of f.tracks) expect(track.stop).not.toHaveBeenCalled();
    expect(f.transcribe).not.toHaveBeenCalled();
  });

  it("disconnects the processor and releases the microphone if connecting the graph fails", async () => {
    const f = setup();
    f.processor.connect.mockImplementationOnce(() => { throw new Error("audio graph unavailable"); });
    await expect(f.capture.start()).rejects.toThrow("audio graph unavailable");
    expect(f.processor.disconnect).toHaveBeenCalledTimes(1);
    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(f.context.close).toHaveBeenCalledTimes(1);
    expect(f.transcribe).not.toHaveBeenCalled();
  });

  it("transcribes an empty recording at the fallback sample rate before capture starts", async () => {
    const transcribe = vi.fn(async () => ({ text: "No speech", elapsedMs: 0 }));
    const capture = createMicPushToTalkCapture({ isAvailable: async () => ({ available: true }), transcribe });
    await expect(capture.stopAndTranscribe()).resolves.toEqual({ text: "No speech", elapsedMs: 0 });
    expect(transcribe).toHaveBeenCalledExactlyOnceWith({ samples: new Float32Array(), sampleRate: 16000 });
  });

  it.each([false, true])("copies chunks in order and releases all resources before transcribe (reject=%s)", async (reject) => {
    const f = setup(false, reject);
    await f.capture.start();
    expect(f.getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(f.context.createMediaStreamSource).toHaveBeenCalledWith(f.stream);
    expect(f.source.connect).toHaveBeenCalledWith(f.processor);
    expect(f.processor.connect).toHaveBeenCalledWith(f.context.destination);
    const buffer = new Float32Array([1, 2]);
    f.processor.onaudioprocess!({ inputBuffer: { getChannelData: () => buffer } });
    buffer.fill(9); // The browser reuses this buffer.
    f.processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array([3]) } });
    if (reject) await expect(f.capture.stopAndTranscribe()).rejects.toThrow("transcription failed");
    else await expect(f.capture.stopAndTranscribe()).resolves.toEqual({ text: "hello", elapsedMs: 1 });
    expect(f.processor.disconnect).toHaveBeenCalledTimes(1);
    expect(f.transcribe).toHaveBeenCalledExactlyOnceWith({ samples: new Float32Array([1, 2, 3]), sampleRate: 48000 });
  });

  it("transcribes PCM at the shared one-minute cap without waiting for release", async () => {
    vi.useFakeTimers();
    const f = setup();
    const statuses: PushToTalkStatus[] = [];
    const deliver = vi.fn();
    const session = createPushToTalkSession({
      source: createPcmVoiceSource({ isAvailable: async () => ({ available: true }), transcribe: f.transcribe }),
      publish: ({ state }) => { statuses.push(state.status); },
      deliver,
    });
    await session.probe();
    session.startHold();
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toBe("recording");
    f.processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array([1, 2]) } });

    await vi.advanceTimersByTimeAsync(59_999);
    expect(f.processor.disconnect).not.toHaveBeenCalled();
    expect(f.transcribe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(statuses.slice(-3)).toEqual(["recording", "transcribing", "idle"]);
    expect(f.processor.onaudioprocess).toBeNull();
    expect(f.processor.disconnect).toHaveBeenCalledTimes(1);
    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledExactlyOnceWith("hello");

    session.endHold();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.transcribe).toHaveBeenCalledExactlyOnceWith({ samples: new Float32Array([1, 2]), sampleRate: 48000 });
    expect(deliver).toHaveBeenCalledExactlyOnceWith("hello");
  });

  it("releases the granted stream and context when audio setup fails during start", async () => {
    const f = setup(true);
    await expect(f.capture.start()).rejects.toThrow("audio setup failed");
    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(f.context.close).toHaveBeenCalledTimes(1);
    expect(f.transcribe).not.toHaveBeenCalled();
  });
});

describe("PCM session cancellation", () => {
  it("drops the graph and samples without calling the speech bridge", async () => {
    const f = setup();
    await f.capture.start();
    f.processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array([1]) } });

    await f.capture.cancel();
    await f.capture.cancel();

    expect(f.processor.onaudioprocess).toBeNull();
    expect(f.processor.disconnect).toHaveBeenCalledTimes(1);
    expect(f.context.close).toHaveBeenCalledTimes(1);
    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(f.transcribe).not.toHaveBeenCalled();
  });

  it.each(["cancel", "stop"] as const)("rejects a pending start and stops a late grant after %s", async (action) => {
    const f = setup();
    let grant!: (stream: typeof f.stream) => void;
    f.getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
    const pending = expect(f.capture.start()).rejects.toMatchObject({ code: "capture-cancelled" });
    if (action === "cancel") await f.capture.cancel();
    else await expect(f.capture.stopAndTranscribe()).rejects.toMatchObject({ code: "capture-cancelled" });
    grant(f.stream);
    await pending;

    for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(f.context.createMediaStreamSource).not.toHaveBeenCalled();
    expect(f.transcribe).not.toHaveBeenCalled();
  });

  it("keeps a discarded start cancelled when the permission request rejects later", async () => {
    const f = setup();
    let deny!: (error: Error) => void;
    f.getUserMedia.mockImplementationOnce(() => new Promise((_resolve, reject) => { deny = reject; }));
    const pending = expect(f.capture.start()).rejects.toMatchObject({ code: "capture-cancelled" });
    await f.capture.cancel();
    deny(new Error("permission denied after cancellation"));
    await pending;
    expect(f.context.createMediaStreamSource).not.toHaveBeenCalled();
  });

  it("ignores audio callbacks queued before stop", async () => {
    const f = setup();
    await f.capture.start();
    const queued = f.processor.onaudioprocess!;
    queued({ inputBuffer: { getChannelData: () => new Float32Array([1]) } });

    const result = f.capture.stopAndTranscribe();
    const getChannelData = vi.fn(() => new Float32Array([2]));
    queued({ inputBuffer: { getChannelData } });
    await result;

    expect(getChannelData).not.toHaveBeenCalled();
    expect(f.transcribe).toHaveBeenCalledExactlyOnceWith({ samples: new Float32Array([1]), sampleRate: 48000 });
  });
});

it("reports missing browser support without probing the host speech bridge", async () => {
  const f = setup();
  const isAvailable = vi.fn(async () => ({ available: false, reason: "host-disabled" }));
  const source = createPcmVoiceSource({ isAvailable, transcribe: f.transcribe });
  await expect(source.isAvailable()).resolves.toEqual({ available: false, reason: "host-disabled" });
  vi.stubGlobal("AudioContext", undefined);
  await expect(source.isAvailable()).resolves.toEqual({ available: false, reason: "capture-unavailable" });
  expect(isAvailable).toHaveBeenCalledTimes(1);
  expect(f.getUserMedia).not.toHaveBeenCalled();
});

it("stops every microphone track even when live preview cancellation throws", async () => {
  const f = setup();
  const failure = new Error("preview cancellation failed");
  const capture = createMicPushToTalkCapture({
    isAvailable: async () => ({ available: true }),
    transcribe: f.transcribe,
    openStream: async () => ({
      write: vi.fn(),
      finish: async () => ({ text: "", elapsedMs: 0 }),
      cancel: () => { throw failure; },
    }),
  });
  await capture.start({ onPreview: vi.fn() });
  await expect(capture.cancel()).rejects.toBe(failure);
  for (const track of f.tracks) expect(track.stop).toHaveBeenCalledTimes(1);
  expect(f.context.close).toHaveBeenCalledTimes(1);
});
