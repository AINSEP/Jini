import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserSpeechSynthesis } from "../speech-synthesis.js";

class FakeUtterance {
  voice: unknown = null;
  lang = "";
  rate = 1;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  constructor(readonly text: string) {}
}

afterEach(() => vi.unstubAllGlobals());

describe("browser speech synthesis", () => {
  it("stops observing voice changes when unsubscribed", () => {
    const synthesis = new EventTarget();
    vi.stubGlobal("speechSynthesis", synthesis);
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    const listener = vi.fn();

    const unsubscribe = createBrowserSpeechSynthesis().onVoicesChanged(listener);
    synthesis.dispatchEvent(new Event("voiceschanged"));
    unsubscribe();
    synthesis.dispatchEvent(new Event("voiceschanged"));

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("lists only local voices and stops playback when aborted", async () => {
    const local = { voiceURI: "urn:local", name: "Local", lang: "en-US", default: false, localService: true };
    const remote = { voiceURI: "urn:remote", name: "Remote", lang: "en-US", default: true, localService: false };
    const synthesis = { getVoices: () => [remote, local], speak: vi.fn(), cancel: vi.fn() };
    vi.stubGlobal("speechSynthesis", synthesis);
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    const speech = createBrowserSpeechSynthesis();
    const controller = new AbortController();

    expect(speech.voices()).toEqual([{ id: "urn:local", label: "Local", language: "en-US", isDefault: false }]);
    await expect(speech.speak({ text: "hello" }, { voiceId: "urn:remote" })).rejects.toMatchObject({ code: "voice-unavailable" });
    const playing = speech.speak({ text: "hello" }, { signal: controller.signal });
    controller.abort(new Error("enough"));

    await expect(playing).rejects.toThrow("enough");
    expect(synthesis.speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: "hello", voice: local }));
    expect(synthesis.cancel).toHaveBeenCalledTimes(1);
  });
});

it.each(["fr-CA", "fr-FR"])("prefers a local voice for browser language %s", async (language) => {
  const defaultVoice = { voiceURI: "en", name: "English", lang: "en-US", localService: true, default: true };
  const french = { voiceURI: "fr", name: "French", lang: "fr-CA", localService: true, default: false };
  const speak = vi.fn((utterance: FakeUtterance) => utterance.onend?.());
  vi.stubGlobal("navigator", { language });
  vi.stubGlobal("speechSynthesis", { getVoices: () => [defaultVoice, french], speak });
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  const speech = createBrowserSpeechSynthesis();

  await speech.speak({ text: "Bonjour" });
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({ voice: french }));
  await speech.speak({ text: "Hello" }, { voiceId: defaultVoice.voiceURI });
  expect(speak).toHaveBeenLastCalledWith(expect.objectContaining({ voice: defaultVoice }));
});

it("prefers a local voice for the browser's language and honors explicit selection", async () => {
  const english = { voiceURI: "local-en", lang: "en-US", default: true, localService: true };
  const french = { voiceURI: "local-fr", lang: "fr-FR", default: false, localService: true };
  const speak = vi.fn((utterance: FakeUtterance) => utterance.onend?.());
  vi.stubGlobal("navigator", { language: "fr-CA" });
  vi.stubGlobal("speechSynthesis", { getVoices: () => [english, french], speak });
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  const speech = createBrowserSpeechSynthesis();

  await speech.speak({ text: "bonjour" });
  await speech.speak({ text: "hello" }, { voiceId: english.voiceURI });
  expect(speak).toHaveBeenNthCalledWith(1, expect.objectContaining({ voice: french }));
  expect(speak).toHaveBeenNthCalledWith(2, expect.objectContaining({ voice: english }));
});
