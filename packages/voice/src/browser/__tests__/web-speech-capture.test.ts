import { afterEach, expect, it, vi } from "vitest";
import { createWebSpeechVoiceSource } from "../index.js";

function installRecognizer() {
  const recognition = {
    lang: "", continuous: false, interimResults: true,
    start: vi.fn(), stop: vi.fn(), abort: vi.fn(),
    onstart: () => {},
    onend: () => {},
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
  expect(recognition.interimResults).toBe(false);
  expect(recognition.start).toHaveBeenCalledTimes(1);
  const result = capture.stopAndTranscribe();
  expect(recognition.stop).toHaveBeenCalledTimes(1);
  recognition.onresult({ results: [
    { isFinal: true, 0: { transcript: "bonjour" } },
    { isFinal: false, 0: { transcript: "partial" } },
  ] });
  recognition.onend();
  expect((await result).text).toBe("bonjour");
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
