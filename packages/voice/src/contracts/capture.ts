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
    /** Called when recording cannot go on while the person is still holding. Finish the capture to
     *  get the words heard so far. */
    onInterrupted?: (failure: Error) => void;
  }): Promise<void>;
  /** Stops capturing, releases the microphone, and transcribes everything buffered since `start`. */
  stopAndTranscribe(): Promise<TranscriptionResult>;
  /** Discards audio and releases the microphone, including any pending acquisition. Never transcribes. */
  cancel(): Promise<void>;
}

/** Whether a source that needs a download before it can run is ready. */
export interface VoiceReadiness {
  readonly status: "checking" | "unsupported" | "needs-download" | "downloading" | "ready" | "failed";
  /** A machine-readable code, for `unsupported` and `failed`. */
  readonly reason?: string | undefined;
}

export interface VoiceReadinessSource {
  getState(): VoiceReadiness;
  /** Returns the unsubscribe. The listener is called on every change. */
  subscribe(listener: (state: VoiceReadiness) => void): () => void;
}

/** The capture implementation and availability probe selected by the host. */
export interface VoiceInputSource {
  isAvailable(): Promise<TranscriptionAvailability>;
  createCapture(): PushToTalkCapture;
  /** Set by sources whose availability can change while shown, so controls can follow it. */
  readonly readiness?: VoiceReadinessSource;
}
