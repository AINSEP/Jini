/** The recognizer is swappable without coupling IPC handlers or composer UI to a native backend.
 * Platform selection is injected so capability policy can be checked without native I/O. */
import type { OpenTranscriptionStream } from "./speech-stream.js";
import type { TranscriptionAvailability, TranscriptionResult } from "./speech-transcription.js";
export interface TranscriptionPort {
  /** Probe capability without capturing audio or prompting for authorization. */
  isAvailable(): Promise<TranscriptionAvailability>;
  /** Transcribe one complete WAV; implementations must not silently fall back to the network. */
  transcribe(args: { wavBuffer: Uint8Array }): Promise<TranscriptionResult>;
  /** Recognise audio as it arrives, still without the network. Absent where it cannot. */
  openStream?: OpenTranscriptionStream;
}
