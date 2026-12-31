import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWebSpeechVoiceSource } from "../index.js";

type Result = { isFinal: boolean; 0: { transcript: string } };

function install() {
  const recognition = {
    lang: "", continuous: false, interimResults: false,
    start: vi.fn(), stop: vi.fn(), abort: vi.fn(),
    onstart: () => {}, onend: () => {},
    onerror: (_event: { error: string }) => {},
    onresult: (_event: { results: Result[] }) => {},
  };
  vi.stubGlobal("SpeechRecognition", vi.fn(function () { return recognition; }));
  const say = (text: string, isFinal = true) => recognition.onresult({ results: [{ isFinal, 0: { transcript: text } }] });
  return { recognition, say };
}

async function hold() {
  const browser = install();
  const capture = createWebSpeechVoiceSource().createCapture();
  const onPreview = vi.fn();
  const onInterrupted = vi.fn();
  const starting = capture.start({ onPreview, onInterrupted });
  browser.recognition.onstart();
  await starting;
  return { ...browser, capture, onPreview, onInterrupted };
}

async function release({ capture, recognition }: Awaited<ReturnType<typeof hold>>) {
  const result = capture.stopAndTranscribe();
  recognition.onend();
  return (await result).text;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a session that ends while the key is held", () => {
  it("starts again and joins the words of both, repeating and losing none", async () => {
    const held = await hold();
    held.say("good morning", false);
    held.recognition.onend();
    expect(held.recognition.start).toHaveBeenCalledTimes(2);
    held.recognition.onstart();
    held.say("to you");
    expect(held.onPreview).toHaveBeenLastCalledWith("good morning to you");
    expect(await release(held)).toBe("good morning to you");
    expect(held.onInterrupted).not.toHaveBeenCalled();
  });

  it("gives up after sessions that keep ending at once, keeping the words", async () => {
    const held = await hold();
    held.say("hello");
    for (let ends = 0; ends < 6; ends += 1) held.recognition.onend?.();
    expect(held.recognition.start).toHaveBeenCalledTimes(5);
    expect(held.onInterrupted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "dictation-interrupted" }));
    expect((await held.capture.stopAndTranscribe()).text).toBe("hello");
  });

  it("keeps going when quiet sessions last", async () => {
    const held = await hold();
    for (let ends = 0; ends < 8; ends += 1) {
      vi.advanceTimersByTime(1_500);
      held.recognition.onend();
    }
    expect(held.recognition.start).toHaveBeenCalledTimes(9);
    expect(held.onInterrupted).not.toHaveBeenCalled();
  });

  it("stops and keeps the words when it cannot be started again", async () => {
    const held = await hold();
    held.say("kept");
    held.recognition.start.mockImplementation(() => { throw new Error("busy"); });
    held.recognition.onend();
    expect(held.onInterrupted).toHaveBeenCalledTimes(1);
    expect((await held.capture.stopAndTranscribe()).text).toBe("kept");
  });

  it("does not restart after a fatal error, and keeps the words heard", async () => {
    const held = await hold();
    held.say("so far");
    held.recognition.onerror({ error: "network" });
    expect(held.recognition.start).toHaveBeenCalledTimes(1);
    expect(held.onInterrupted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "speech-service-unreachable" }));
    expect((await held.capture.stopAndTranscribe()).text).toBe("so far");
  });

  it("reports a fatal error with no words as that error", async () => {
    const held = await hold();
    held.recognition.onerror({ error: "network" });
    expect(held.onInterrupted).toHaveBeenCalledTimes(1);
    await expect(held.capture.stopAndTranscribe()).rejects.toMatchObject({ code: "speech-service-unreachable" });
  });

  it("does not restart after release or cancel", async () => {
    const released = await hold();
    await release(released);
    expect(released.recognition.start).toHaveBeenCalledTimes(1);
    const cancelled = await hold();
    const onend = cancelled.recognition.onend;
    await cancelled.capture.cancel();
    onend();
    expect(cancelled.recognition.start).toHaveBeenCalledTimes(1);
  });
});
