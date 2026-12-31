// @vitest-environment jsdom
import vm from "node:vm";
import { readdirSync, readFileSync } from "node:fs";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOnDeviceWebSpeechVoiceSource, createWebSpeechVoiceSource } from "../../browser/web-speech-capture.js";
import { PushToTalkMicButton } from "../../react/PushToTalkMicButton.js";
import { FAKE_SPEECH_RECOGNITION_SCRIPT, installFakeSpeechRecognition, performSpaceHold } from "../index.js";

type Page = Record<string, any>;
let uninstall: (() => void) | undefined;

afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  delete (window as Page).__fakeSpeech;
  cleanup();
  vi.useRealTimers();
});

/** A recognizer as a page script would drive it, recording every callback. */
function listen(Recognizer: any) {
  const recognition = new Recognizer();
  const seen: unknown[][] = [];
  recognition.onstart = () => seen.push(["start"]);
  recognition.onresult = (event: any) => seen.push(["result", event.resultIndex, event.results[0][0].transcript, event.results[0].isFinal]);
  recognition.onerror = (event: any) => seen.push(["error", event.error]);
  recognition.onend = () => seen.push(["end"]);
  return { recognition, seen };
}

describe("fake speech recognition", () => {
  it("says the words one at a time, then the final result on stop", async () => {
    vi.useFakeTimers();
    uninstall = installFakeSpeechRecognition();
    (window as Page).__fakeSpeech.words = "hello there friend";
    const { recognition, seen } = listen((window as Page).SpeechRecognition);
    const heard = vi.fn();
    recognition.addEventListener("result", heard);
    recognition.start();
    expect(() => recognition.start()).toThrow("already started");
    await vi.advanceTimersByTimeAsync(100 + 250 * 2);
    recognition.stop();
    await vi.advanceTimersByTimeAsync(50);
    expect(seen).toEqual([["start"], ["result", 0, "hello", false], ["result", 0, "hello there", false], ["result", 0, "hello there", true], ["end"]]);
    expect(heard).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seen).toHaveLength(5);
  });

  it("reads the settings at each start, fails on request and is silent after abort", async () => {
    vi.useFakeTimers();
    uninstall = installFakeSpeechRecognition();
    const { recognition, seen } = listen((window as Page).webkitSpeechRecognition);
    Object.assign((window as Page).__fakeSpeech, { error: "network", startMs: 10 });
    recognition.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual([["error", "network"], ["end"]]);

    Object.assign((window as Page).__fakeSpeech, { error: null, words: ["one"], wordMs: 5 });
    recognition.start();
    recognition.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen).toHaveLength(2);

    // Released before anything was heard: no result, only the end.
    recognition.start();
    recognition.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen.slice(2)).toEqual([["end"]]);
  });

  it("claims the on-device support Jini's sources check for, and restores what was there", async () => {
    const original = function Original() {};
    (window as Page).SpeechRecognition = original;
    const undo = installFakeSpeechRecognition();
    expect(installFakeSpeechRecognition()).toBe(undo);
    const Fake = (window as Page).SpeechRecognition;
    expect(Fake).not.toBe(original);
    await expect(Fake.available()).resolves.toBe("available");
    await expect(Fake.install()).resolves.toBe(true);
    expect("processLocally" in new Fake()).toBe(true);
    await expect(createOnDeviceWebSpeechVoiceSource().isAvailable()).resolves.toEqual({ available: true });
    undo();
    expect((window as Page).SpeechRecognition).toBe(original);
    expect("webkitSpeechRecognition" in window).toBe(false);
    delete (window as Page).SpeechRecognition;
  });

  it("works from script text alone, in a page that has nothing of this module", () => {
    class FakeEventTarget extends EventTarget {}
    const page: Page = { EventTarget: FakeEventTarget, Event, DOMException, setTimeout, clearTimeout };
    page.window = page;
    vm.runInNewContext(FAKE_SPEECH_RECOGNITION_SCRIPT, page);
    expect(typeof page.SpeechRecognition).toBe("function");
    expect(page.__fakeSpeech).toEqual({ words: "", wordMs: 250, startMs: 100, error: null });
    page.__fakeSpeechUninstall();
    expect(page.SpeechRecognition).toBeUndefined();
  });

  it("fills the composer through a real Space hold", async () => {
    vi.useFakeTimers();
    uninstall = installFakeSpeechRecognition();
    (window as Page).__fakeSpeech.words = "good morning";
    const onTranscript = vi.fn();
    render(
      <div className="jini-composer">
        <textarea className="jini-composer-input" />
        <PushToTalkMicButton source={createWebSpeechVoiceSource()} onTranscript={onTranscript} />
      </div>,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    const shown: string[] = [];
    textarea.addEventListener("input", () => shown.push(textarea.value));
    await act(() => performSpaceHold({ textarea }, { holdMs: 1_000, wait: (ms) => vi.advanceTimersByTimeAsync(ms) }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(shown).toContain("good morning");
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("good morning");
  });

  it("is reachable only from the testing entry", () => {
    const source = `${__dirname}/../../`;
    const importers = (readdirSync(source, { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file) && !file.startsWith("testing") && !file.includes("__tests__"))
      .filter((file) => /fake-speech-recognition|\/testing\//.test(readFileSync(source + file, "utf8")));
    expect(importers).toEqual([]);
  });
});
