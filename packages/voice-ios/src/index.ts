import type { TranscriptionPort, UnsupportedVoicePlatformError as UnsupportedError } from "@jini-ai/voice";

export class UnsupportedVoicePlatformError extends Error implements UnsupportedError {
  readonly code = "unsupported-on-platform";
  readonly platform = "ios";

  constructor() {
    super("Voice transcription is unsupported on this platform (ios).");
    this.name = "UnsupportedVoicePlatformError";
  }
}

/** Stub for the planned iOS native transcription adapter. */
export function createIosTranscriptionPort(): TranscriptionPort {
  return {
    async isAvailable() { return { available: false, reason: "unsupported-on-platform" }; },
    async transcribe() { throw new UnsupportedVoicePlatformError(); },
  };
}
