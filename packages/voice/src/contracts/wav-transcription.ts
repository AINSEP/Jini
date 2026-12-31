/** The recognizer is swappable without coupling IPC handlers or composer UI to a native backend.
 * Platform selection is injected so capability policy can be checked without native I/O. */
import type { OpenTranscriptionStream } from "./speech-stream.js";
import type { TranscriptionAvailability, TranscriptionResult } from "./speech-transcription.js";
/** How far a port's own setup has got; `getting-ready` is, for example, compiling a helper. */
export type TranscriptionReadiness = "not-prepared" | "getting-ready" | "ready" | "failed";
export type TranscriptionPreparation = { ready: true } | { ready: false; reason: string };

export interface TranscriptionPort {
  /** Probe capability without capturing audio or prompting for authorization. */
  isAvailable(): Promise<TranscriptionAvailability>;
  /** Transcribe one complete WAV; implementations must not silently fall back to the network. */
  transcribe(args: { wavBuffer: Uint8Array }): Promise<TranscriptionResult>;
  /** Recognise audio as it arrives, still without the network. Absent where it cannot. */
  openStream?: OpenTranscriptionStream;
  /** Do slow first-use setup now. Callers share one attempt; after a failure it can be retried. */
  prepare?(): Promise<TranscriptionPreparation>;
  /** Where that setup stands, without waiting for it. */
  readiness?(): TranscriptionReadiness;
}
