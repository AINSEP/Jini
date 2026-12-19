import { UnsupportedVoicePlatformError } from "@jini-ai/voice";
import type { TranscriptionPort } from "@jini-ai/voice";

/** Stub for the planned Windows native transcription adapter. */
export function createWindowsTranscriptionPort(): TranscriptionPort {
  return {
    async isAvailable() { return { available: false, reason: "unsupported-on-platform" }; },
    async transcribe() { throw new UnsupportedVoicePlatformError("windows"); },
  };
}
