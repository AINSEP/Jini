import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SpeechBridge, TranscriptionAvailability } from "../../contracts/speech-transcription.js";
import { preferSpeechBridge, transcriptionWaitMs } from "../../index.js";

beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

const stream = { write: vi.fn(), finish: vi.fn(async () => ({ text: "", elapsedMs: 1 })), cancel: vi.fn() };
function bridge(text: string, availability: () => Promise<TranscriptionAvailability>, live = true) {
  return { isAvailable: vi.fn(availability), transcribe: vi.fn(async () => ({ text, elapsedMs: 1 })),
    ...(live ? { openStream: vi.fn(async () => ({ ...stream })) } : {}) } satisfies SpeechBridge;
}
const yes = async () => ({ available: true });
const no = async () => ({ available: false, reason: "not-supported" });
const broken = async (): Promise<TranscriptionAvailability> => { throw new Error("gone"); };
const recording = { samples: [0], sampleRate: 16_000 };
const request = { sampleRate: 16_000, onPartial: vi.fn() };

it("uses the preferred source while it is available", async () => {
  const preferred = bridge("first", yes);
  const fallback = bridge("second", yes);
  const both = preferSpeechBridge({ preferred, fallback });
  await expect(both.isAvailable()).resolves.toEqual({ available: true });
  await expect(both.transcribe(recording)).resolves.toEqual({ text: "first", elapsedMs: 1 });
  await both.openStream!(request);
  expect(preferred.openStream).toHaveBeenCalledWith(request);
  expect(fallback.isAvailable).not.toHaveBeenCalled();
  expect(fallback.openStream).not.toHaveBeenCalled();
});

it.each([["says it is unavailable", no], ["can not answer", broken]])("falls back when the preferred source %s", async (_name, availability) => {
  const preferred = bridge("first", availability);
  const fallback = bridge("second", yes);
  const both = preferSpeechBridge({ preferred, fallback });
  await expect(both.isAvailable()).resolves.toEqual({ available: true });
  await expect(both.transcribe(recording)).resolves.toEqual({ text: "second", elapsedMs: 1 });
  await both.openStream!(request);
  expect(fallback.openStream).toHaveBeenCalledWith(request);
  expect(preferred.transcribe).not.toHaveBeenCalled();
  expect(preferred.openStream).not.toHaveBeenCalled();
});

it("reports the fallback's reason when neither is available", async () => {
  const both = preferSpeechBridge({ preferred: bridge("first", no), fallback: bridge("second", async () => ({ available: false, reason: "denied" })) });
  await expect(both.isAvailable()).resolves.toEqual({ available: false, reason: "denied" });
});

it("offers live words only when a source has them, and none when the chosen one lacks them", async () => {
  expect(preferSpeechBridge({ preferred: bridge("first", yes, false), fallback: bridge("second", yes, false) }).openStream).toBeUndefined();
  const mixed = preferSpeechBridge({ preferred: bridge("first", yes, false), fallback: bridge("second", yes) });
  await expect(mixed.openStream!(request)).resolves.toBeUndefined();
});

it("exports the transcription wait from the package root", () => {
  expect(transcriptionWaitMs({ recordingMs: 10_000 })).toBe(60_000);
});
