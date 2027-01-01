/**
 * @file How long a recording's transcription may take. The same rule as `recognitionTimeoutSeconds`
 * in `macos/speech-helper.swift`, plus the time the helper may spend before it starts recognizing.
 */
const RECOGNITION_MIN_MS = 30_000;
const RECOGNITION_MAX_MS = 300_000;
/** The helper's 15 s speech-permission wait, and starting the process. */
const BEFORE_RECOGNITION_MS = 20_000;

/** Grows with the recording, so a long one is not given up on early. */
export function transcriptionWaitMs({ recordingMs }: { recordingMs: number }): number {
  // Reserve the helper’s final progress interval for long recordings.
  const grace = recordingMs > RECOGNITION_MIN_MS ? RECOGNITION_MIN_MS : 0;
  const recognition = Math.min(Math.max(RECOGNITION_MIN_MS + recordingMs + grace, RECOGNITION_MIN_MS), RECOGNITION_MAX_MS);
  return recognition + BEFORE_RECOGNITION_MS;
}
