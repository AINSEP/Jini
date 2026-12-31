import type { TranscriptionAvailability, TranscriptionResult } from "./speech-transcription.js";

/** One microphone session. Create a new session for each hold. */
export interface PushToTalkCapture {
  /** Requests the microphone and starts buffering audio. Rejects with a human-readable reason
   *  (e.g. the browser's own permission-denied message) if the user or OS refuses access. */
  start(options?: {
    /** Called if the duration limit stops a started recording. The clip is ready to finish. */
    onDurationLimit?: () => void;
    /** The words heard so far in this recording, replacing any earlier preview. A capture that
     *  cannot preview never calls it. */
    onPreview?: (text: string) => void;
  }): Promise<void>;
  /** Stops capturing, releases the microphone, and transcribes everything buffered since `start`. */
  stopAndTranscribe(): Promise<TranscriptionResult>;
  /** Discards audio and releases the microphone, including any pending acquisition. Never transcribes. */
  cancel(): Promise<void>;
}

/** The capture implementation and availability probe selected by the host. */
export interface VoiceInputSource {
  isAvailable(): Promise<TranscriptionAvailability>;
  createCapture(): PushToTalkCapture;
}
