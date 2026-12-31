import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpeechBridge, TranscriptionStreamRequest } from "../../index.js";
import { createMicPushToTalkCapture } from "../pcm-capture.js";

function microphone() {
  const processor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null as ((event: unknown) => void) | null };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
  vi.stubGlobal("AudioContext", class {
    sampleRate = 48000;
    destination = {};
    createMediaStreamSource = () => ({ connect: () => {} });
    createScriptProcessor = () => processor;
    close = async () => {};
  });
  return (...samples: number[]) => processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(samples) } });
}

function bridge(finish = async () => ({ text: "Good morning.", elapsedMs: 2 })) {
  const stream = { write: vi.fn(), finish: vi.fn(finish), cancel: vi.fn() };
  let request!: TranscriptionStreamRequest;
  let opened!: (value: typeof stream | undefined) => void;
  // `null` answers "no stream"; a missing argument gives the fake one.
  const speech = {
    isAvailable: async () => ({ available: true }),
    transcribe: vi.fn<SpeechBridge["transcribe"]>(async () => ({ text: "from the recording", elapsedMs: 1 })),
    openStream: vi.fn((next: TranscriptionStreamRequest) => {
      request = next;
      return new Promise<typeof stream | undefined>((resolve) => { opened = resolve; });
    }),
  };
  return { speech, stream, partial: (text: string) => request.onPartial(text), open: (value: typeof stream | null = stream) => opened(value ?? undefined) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function holding(fake = bridge()) {
  const speak = microphone();
  const capture = createMicPushToTalkCapture(fake.speech);
  const onPreview = vi.fn();
  await capture.start({ onPreview });
  return { ...fake, speak, capture, onPreview };
}

afterEach(() => vi.unstubAllGlobals());

describe("live words from a recording", () => {
  it("streams everything from the first sample, previews partials and ends with the final text only", async () => {
    const { speech, stream, speak, open, partial, capture, onPreview } = await holding();
    speak(1);
    expect(speech.openStream).toHaveBeenCalledWith(expect.objectContaining({ sampleRate: 48000 }));
    open();
    await settle();
    speak(2);
    expect(stream.write.mock.calls).toEqual([[new Float32Array([1])], [new Float32Array([2])]]);
    partial("good");
    partial("good morning");
    expect(onPreview.mock.calls).toEqual([["good"], ["good morning"]]);
    await expect(capture.stopAndTranscribe()).resolves.toEqual({ text: "Good morning.", elapsedMs: 2 });
    partial("too late");
    expect(onPreview).toHaveBeenCalledTimes(2);
    expect(speech.transcribe).not.toHaveBeenCalled();
  });

  it("transcribes the whole recording when the live recognizer fails mid-hold", async () => {
    const { speech, speak, open, capture } = await holding(bridge(async () => { throw new Error("helper crashed"); }));
    open();
    await settle();
    speak(1, 2);
    await expect(capture.stopAndTranscribe()).resolves.toEqual({ text: "from the recording", elapsedMs: 1 });
    expect(speech.transcribe).toHaveBeenCalledExactlyOnceWith({ samples: new Float32Array([1, 2]), sampleRate: 48000 });
  });

  it("does not wait for a recognizer still starting at release, and discards it when it arrives", async () => {
    const { stream, speak, open, capture } = await holding();
    speak(1);
    await expect(capture.stopAndTranscribe()).resolves.toEqual({ text: "from the recording", elapsedMs: 1 });
    open();
    await settle();
    expect(stream.cancel).toHaveBeenCalledTimes(1);
    expect(stream.write).not.toHaveBeenCalled();
  });

  it.each(["before", "after"])("cancels the recognizer when the hold is cancelled %s it opens", async (when) => {
    const { stream, open, capture, speech } = await holding();
    if (when === "after") { open(); await settle(); }
    await capture.cancel();
    if (when === "before") open();
    await settle();
    expect(stream.cancel).toHaveBeenCalledTimes(1);
    expect(speech.transcribe).not.toHaveBeenCalled();
  });

  it("delivers nothing for a hold cancelled while the final text is on its way", async () => {
    let fail!: (error: Error) => void;
    const { open, capture, speech } = await holding(bridge(() => new Promise((_resolve, reject) => { fail = reject; })));
    open();
    await settle();
    const result = expect(capture.stopAndTranscribe()).rejects.toMatchObject({ code: "capture-cancelled" });
    await settle();
    await capture.cancel();
    fail(new Error("stopped"));
    await result;
    expect(speech.transcribe).not.toHaveBeenCalled();
  });

  it.each([
    ["there is none", undefined],
    ["opening it fails", "reject"],
  ])("records as before when %s", async (_name, mode) => {
    const fake = bridge();
    if (mode === "reject") fake.speech.openStream.mockImplementation(async () => { throw new Error("no handler"); });
    const { capture, speak, open } = await holding(fake);
    if (mode === undefined) open(null);
    await settle();
    speak(1);
    await expect(capture.stopAndTranscribe()).resolves.toEqual({ text: "from the recording", elapsedMs: 1 });
  });

  it("opens no recognizer for a caller that shows no preview", async () => {
    const { speech } = bridge();
    microphone();
    await createMicPushToTalkCapture(speech).start();
    expect(speech.openStream).not.toHaveBeenCalled();
  });
});

it("calls a host's bridge as a method, so one written as a class keeps its state", async () => {
  microphone();
  class Bridge implements SpeechBridge {
    readonly opened: number[] = [];
    isAvailable = async () => ({ available: true });
    transcribe = async () => ({ text: "", elapsedMs: 0 });
    async openStream({ sampleRate }: TranscriptionStreamRequest) {
      this.opened.push(sampleRate);
      return undefined;
    }
  }
  const speech = new Bridge();
  const capture = createMicPushToTalkCapture(speech);
  await capture.start({ onPreview: () => {} });
  expect(speech.opened).toEqual([48000]);
  await capture.cancel();
});
