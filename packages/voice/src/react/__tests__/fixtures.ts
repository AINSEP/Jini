import { vi } from "vitest";
import type { PushToTalkCapture, VoiceInputSource } from "../../contracts/capture.js";
import type { TranscriptionResult } from "../../contracts/speech-transcription.js";

export function transcript(text: string): TranscriptionResult {
  return { text, elapsedMs: 1 };
}

export function fakeCapture(overrides: Partial<PushToTalkCapture> = {}): PushToTalkCapture {
  return {
    start: vi.fn().mockResolvedValue(undefined),
    stopAndTranscribe: vi.fn().mockResolvedValue(transcript("")),
    cancel: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

export function fakeSource(overrides: Partial<VoiceInputSource> = {}): VoiceInputSource {
  return {
    isAvailable: vi.fn().mockResolvedValue({ available: true }),
    createCapture: vi.fn(() => fakeCapture()),
    ...overrides,
  };
}

export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((succeed, fail) => {
    resolve = succeed;
    reject = fail;
  });
  return { promise, resolve, reject };
}
