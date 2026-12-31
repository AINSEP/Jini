/**
 * @file Names the helper's own failure reasons. Anything else the helper says is free text from
 * macOS, which can quote a path, so it gets no code and the page keeps the general sentence.
 */
import { VoiceCaptureError, voiceCaptureFailureCode, VOICE_CAPTURE_FAILURES } from "../core/voice-capture-failures.js";

type SpeechFailureCode = Extract<keyof typeof VOICE_CAPTURE_FAILURES, `speech-${string}`>;

const HELPER_REASONS: ReadonlyArray<readonly [prefix: string, code: SpeechFailureCode]> = [
  ["speech-recognition-not-authorized:denied", "speech-permission-denied"],
  ["speech-recognition-not-authorized:restricted", "speech-permission-restricted"],
  ["speech-recognition-not-authorized:not-determined", "speech-permission-not-answered"],
  ["on-device-recognition-unavailable", "speech-on-device-unavailable"],
  ["no-recognizer-for-locale", "speech-language-unsupported"],
  ["timed-out-after-", "speech-timed-out"],
  ["prebuilt-helper-", "speech-helper-unavailable"],
];

export function speechFailureCode(reason: string): SpeechFailureCode | undefined {
  return HELPER_REASONS.find(([prefix]) => reason.startsWith(prefix))?.[1];
}

/** The host's wording stays the message; `code` travels beside it for the IPC boundary to read. */
export function speechFailure({ message, code }: { message: string; code: SpeechFailureCode | undefined }): Error {
  return code === undefined ? new Error(message) : Object.assign(new Error(message), { code });
}

/** The plain sentence for a failure that carries a speech code, or `undefined`. */
export function speechFailureCopy(error: unknown): string | undefined {
  const code = voiceCaptureFailureCode(error);
  return code?.startsWith("speech-") ? new VoiceCaptureError(code).message : undefined;
}
