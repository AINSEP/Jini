import type { TranscriptionPort, UnsupportedVoicePlatformError as UnsupportedError } from "@jini-ai/voice";

export class UnsupportedVoicePlatformError extends Error implements UnsupportedError {
  readonly code = "unsupported-on-platform";
  readonly platform = "windows";

  constructor() {
    super("Voice transcription is unsupported on this platform (windows).");
    this.name = "UnsupportedVoicePlatformError";
  }
}

/** Stub for the planned Windows native transcription adapter. */
export function createWindowsTranscriptionPort(): TranscriptionPort {
  return {
    async isAvailable() { return { available: false, reason: "unsupported-on-platform" }; },
    async transcribe() { throw new UnsupportedVoicePlatformError(); },
  };
}
