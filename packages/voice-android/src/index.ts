import { UnsupportedVoicePlatformError } from "@jini-ai/voice";
import type { TranscriptionPort } from "@jini-ai/voice";

/** Stub for the planned Android native transcription adapter. */
export function createAndroidTranscriptionPort(): TranscriptionPort {
  return {
    async isAvailable() { return { available: false, reason: "unsupported-on-platform" }; },
    async transcribe() { throw new UnsupportedVoicePlatformError("android"); },
  };
}
