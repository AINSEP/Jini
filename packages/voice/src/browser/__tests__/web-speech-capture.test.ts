import { afterEach, describe, expect, it, vi } from "vitest";
import { createOnDeviceWebSpeechVoiceSource, createWebSpeechVoiceSource } from "../index.js";

function installRecognizer() {
  const recognition = {
    lang: "", continuous: false, interimResults: true,
    start: vi.fn(), stop: vi.fn(), abort: vi.fn(),
    onstart: () => {},
    onend: () => {},
    processLocally: false,
    onerror: (_event: { error: string }) => {},
    onresult: (_event: { results: Array<{ isFinal: boolean; 0: { transcript: string } }> }) => {},
  };
  const Constructor = vi.fn(function () { return recognition; });
  vi.stubGlobal("SpeechRecognition", undefined);
  vi.stubGlobal("webkitSpeechRecognition", Constructor);
  return { recognition, Constructor };
}

afterEach(() => vi.unstubAllGlobals());

it("probes without starting and delivers accumulated final speech on release", async () => {
  const { recognition, Constructor } = installRecognizer();
  const source = createWebSpeechVoiceSource({ language: "fr-FR" });
  await expect(source.isAvailable()).resolves.toEqual({ available: true });
  expect(Constructor).not.toHaveBeenCalled();
  const capture = source.createCapture();
  const starting = capture.start();
  recognition.onstart();
  await starting;
  expect(recognition.lang).toBe("fr-FR");
  expect(recognition.continuous).toBe(true);
  expect(recognition.interimResults).toBe(true);
  expect(recognition.start).toHaveBeenCalledTimes(1);
  const result = capture.stopAndTranscribe();
  expect(recognition.stop).toHaveBeenCalledTimes(1);
  recognition.onresult({ results: [
    { isFinal: true, 0: { transcript: "bonjour" } },
    { isFinal: false, 0: { transcript: "partial" } },
  ] });
  recognition.onend();
  expect((await result).text).toBe("bonjour partial");
});

it("aborts a pending start and rejects its capture as cancelled", async () => {
  const { recognition } = installRecognizer();
  const capture = createWebSpeechVoiceSource().createCapture();
  const starting = expect(capture.start()).rejects.toMatchObject({ code: "capture-cancelled" });
  await capture.cancel();
  await starting;
  expect(recognition.abort).toHaveBeenCalledTimes(1);
  await expect(capture.stopAndTranscribe()).rejects.toMatchObject({ code: "capture-cancelled" });
});

describe("on-device web speech", () => {
  it("downloads the language pack on request and never starts a server-capable recognizer", async () => {
    let status = "downloadable";
    class ServerOnly {
      static available = vi.fn(async () => status);
      static install = vi.fn(async () => { status = "available"; return true; });
      start = vi.fn();
    }
    vi.stubGlobal("SpeechRecognition", ServerOnly);
    const source = createOnDeviceWebSpeechVoiceSource({ language: "fr-FR" });
    await expect(source.isAvailable()).resolves.toEqual({ available: false, reason: "browser-on-device-unsupported" });
    await expect(source.createCapture().start()).rejects.toMatchObject({ code: "browser-on-device-unsupported" });

    class Local extends ServerOnly { processLocally = false; }
    vi.stubGlobal("SpeechRecognition", Local);
    await expect(source.isAvailable()).resolves.toEqual({ available: false, reason: "browser-language-pack-required" });
    await expect(source.prepare()).resolves.toEqual({ available: true });
    expect(ServerOnly.install).toHaveBeenCalledExactlyOnceWith({ langs: ["fr-FR"], processLocally: true });
  });
});

it.each([
  ["not-allowed", "microphone-access-denied"],
  ["service-not-allowed", "recognition-service-denied"],
  ["language-not-supported", "browser-language-unavailable"],
  // The rest of the specification's error codes. No grammar or phrase list is ever set, so those
  // two cannot be acted on and stay with the general failure, as does anything unknown.
  ["network", "speech-service-unreachable"],
  ["audio-capture", "microphone-unavailable"],
  ["aborted", "capture-cancelled"],
  ["bad-grammar", "recording-failed"],
  ["phrases-not-supported", "recording-failed"],
  ["something-new", "recording-failed"],
])("preserves the browser recognition failure %s", async (error, code) => {
  const { recognition } = installRecognizer();
  const capture = createWebSpeechVoiceSource().createCapture();
  const starting = expect(capture.start()).rejects.toMatchObject({ code, cause: error });
  recognition.onerror({ error });
  await starting;
});

it.each([
  ["not-allowed", "microphone-access-denied"],
  ["language-not-supported", "browser-language-unavailable"],
])("reports the browser's %s recognition error", async (error, code) => {
  const { recognition } = installRecognizer();
  const capture = createOnDeviceWebSpeechVoiceSource().createCapture();
  const starting = expect(capture.start()).rejects.toMatchObject({ code, cause: error });
  expect(recognition.processLocally).toBe(true);
  recognition.onerror({ error });
  await starting;
});

it("blames the microphone, not the person, when recognition ends before it started", async () => {
  const { recognition } = installRecognizer();
  const capture = createWebSpeechVoiceSource().createCapture();
  const starting = expect(capture.start()).rejects.toMatchObject({
    code: "microphone-did-not-start",
    message: "The microphone did not start. Check which microphone your browser is using, and that the browser is allowed to use it in your computer's privacy settings.",
  });
  recognition.onend();
  await starting;
});

it("previews final and interim words once each, and keeps words still interim at release", async () => {
  const { recognition } = installRecognizer();
  const capture = createWebSpeechVoiceSource().createCapture();
  const onPreview = vi.fn((_text: string) => { throw new Error("host callback"); });
  const starting = capture.start({ onPreview });
  recognition.onstart();
  await starting;
  expect(recognition.interimResults).toBe(true);
  recognition.onresult({ results: [
    { isFinal: true, 0: { transcript: " good  morning " } },
    { isFinal: false, 0: { transcript: " to" } },
    { isFinal: false, 0: { transcript: " you" } },
  ] });
  expect(onPreview).toHaveBeenLastCalledWith("good morning to you");
  const result = capture.stopAndTranscribe();
  // Some engines drop the unfinished entries on stop instead of finalizing them.
  recognition.onresult({ results: [{ isFinal: true, 0: { transcript: "good morning" } }] });
  recognition.onend();
  expect((await result).text).toBe("good morning to you");
});

it("bounds the preview length", async () => {
  const { recognition } = installRecognizer();
  const capture = createWebSpeechVoiceSource().createCapture();
  const onPreview = vi.fn();
  const starting = capture.start({ onPreview });
  recognition.onstart();
  await starting;
  recognition.onresult({ results: [{ isFinal: false, 0: { transcript: "a".repeat(30_000) } }] });
  expect(onPreview.mock.calls[0]![0]).toHaveLength(20_000);
  await capture.cancel();
});
