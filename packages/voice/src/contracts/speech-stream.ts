import type { TranscriptionResult } from "./speech-transcription.js";

/**
 * One recording recognised while it is still being made. It only ever adds live words: whoever
 * opens one keeps the whole recording, and transcribes that if `finish` rejects.
 */
export interface TranscriptionStream {
  /** Mono PCM at the rate the stream was opened with, in order. */
  write(samples: Float32Array): void;
  /** The authoritative transcript of everything written. Rejects if the stream has failed. */
  finish(): Promise<TranscriptionResult>;
  /** Discard the audio and release the recognizer. Safe to call more than once. */
  cancel(): void;
}

export interface TranscriptionStreamRequest {
  sampleRate: number;
  /** All the words heard so far, replacing any earlier ones. */
  onPartial: (text: string) => void;
}

/** Resolves `undefined` when live recognition is not available. */
export type OpenTranscriptionStream = (request: TranscriptionStreamRequest) => Promise<TranscriptionStream | undefined>;
