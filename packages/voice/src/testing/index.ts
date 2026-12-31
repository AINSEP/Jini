import type { TranscriptionResult } from "../contracts/speech-transcription.js";
import type { TranscriptionPort } from "../contracts/wav-transcription.js";

export interface TranscriptionFixture {
  wavBuffer: Uint8Array;
  expectedText: string;
}

/** Run a known WAV through the same provider contract used by the host. */
export async function assertTranscriptionFixture(
  port: TranscriptionPort,
  fixture: TranscriptionFixture,
): Promise<TranscriptionResult> {
  const availability = await port.isAvailable();
  // CI must fail visibly if its configured provider cannot run.
  if (!availability.available) throw new Error(`Transcription provider unavailable: ${availability.reason ?? "unknown reason"}`);
  const result = await port.transcribe({ wavBuffer: new Uint8Array(fixture.wavBuffer) });
  // Exact comparison catches dropped words as well as empty and unexpected responses.
  if (result.text !== fixture.expectedText) {
    throw new Error(`Expected transcript ${JSON.stringify(fixture.expectedText)}, received ${JSON.stringify(result.text)}`);
  }
  // Hosts use elapsedMs for latency telemetry, so invalid timing is a contract failure.
  if (!Number.isFinite(result.elapsedMs) || result.elapsedMs < 0) {
    throw new Error("Transcription must report a finite, non-negative elapsedMs");
  }
  return result;
}

export { createFakeVoiceSource, type FakeVoiceSourceOptions } from "./fake-voice-source.js";
export { performSpaceHold, type SpaceHoldOptions } from "./space-hold.js";
export { FAKE_SPEECH_RECOGNITION_SCRIPT, installFakeSpeechRecognition, type FakeSpeechSettings } from "./fake-speech-recognition.js";
