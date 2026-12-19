import type { TranscriptionPort, UnsupportedVoicePlatformError as UnsupportedError } from "@jini-ai/voice";

export class UnsupportedVoicePlatformError extends Error implements UnsupportedError {
  readonly code = "unsupported-on-platform";
  readonly platform = "android";

  constructor() {
    super("Voice transcription is unsupported on this platform (android).");
    this.name = "UnsupportedVoicePlatformError";
  }
}

/** Stub for the planned Android native transcription adapter. */
export function createAndroidTranscriptionPort(): TranscriptionPort {
  return {
    async isAvailable() { return { available: false, reason: "unsupported-on-platform" }; },
    async transcribe() { throw new UnsupportedVoicePlatformError(); },
  };
}
