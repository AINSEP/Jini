import type { TranscriptionResult } from "../contracts/speech-transcription.js";
import type { TranscriptionPort } from "../contracts/wav-transcription.js";
import { wordProblem } from "./word-match.js";

export interface TranscriptionFixture {
  wavBuffer: Uint8Array;
  expectedText: string;
}

export interface TranscriptionFixtureOptions {
  /**
   * Compare words instead of text: capitals and punctuation are ignored and up to this many words
   * may differ. A dropped or added word always fails.
   */
  wordMatch?: { maxWrongWords: number } | undefined;
}

/** `undefined` when the text passes, else what to add to the failure, which may be nothing. */
function textProblem(received: string, expected: string, wordMatch: TranscriptionFixtureOptions["wordMatch"]): string | undefined {
  if (wordMatch) return wordProblem(received, expected, wordMatch.maxWrongWords);
  return received === expected ? undefined : "";
}

/** Exact comparison catches dropped words as well as empty and unexpected responses. */
function checkText(received: string, expected: string, wordMatch: TranscriptionFixtureOptions["wordMatch"]): void {
  const problem = textProblem(received, expected, wordMatch);
  if (problem === undefined) return;
  const detail = problem && ` (${problem})`;
  throw new Error(`Expected transcript ${JSON.stringify(expected)}, received ${JSON.stringify(received)}${detail}`);
}

/** Run a known WAV through the same provider contract used by the host. */
export async function assertTranscriptionFixture(
  port: TranscriptionPort,
  fixture: TranscriptionFixture,
  { wordMatch }: TranscriptionFixtureOptions = {},
): Promise<TranscriptionResult> {
  const availability = await port.isAvailable();
  // CI must fail visibly if its configured provider cannot run.
  if (!availability.available) throw new Error(`Transcription provider unavailable: ${availability.reason ?? "unknown reason"}`);
  const result = await port.transcribe({ wavBuffer: new Uint8Array(fixture.wavBuffer) });
  checkText(result.text, fixture.expectedText, wordMatch);
  // Hosts use elapsedMs for latency telemetry, so invalid timing is a contract failure.
  if (!Number.isFinite(result.elapsedMs) || result.elapsedMs < 0) {
    throw new Error("Transcription must report a finite, non-negative elapsedMs");
  }
  return result;
}

export { createFakeVoiceSource, type FakeVoiceSourceOptions } from "./fake-voice-source.js";
export { performSpaceHold, type SpaceHoldOptions } from "./space-hold.js";
export { FAKE_SPEECH_RECOGNITION_SCRIPT, installFakeSpeechRecognition, type FakeSpeechSettings } from "./fake-speech-recognition.js";
