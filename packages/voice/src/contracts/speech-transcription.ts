/**
 * @file The neutral on-device speech contract shared by a desktop shell's main process, its
 * sandboxed preload bridge, and the renderer-side voice input that calls it. One definition here
 * means the shell and the renderer cannot drift apart on the wire shape that crosses the IPC
 * boundary.
 */
import type { OpenTranscriptionStream } from "./speech-stream.js";

/** Successful recognition of silence returns empty text, never null; elapsedMs supports latency logs. */
export interface TranscriptionResult { text: string; elapsedMs: number }

/**
 * Whether the recognizer can run now; `reason` carries a host-owned code explaining why not.
 * `permission` is set when the recognizer is available but the operating system has not yet been
 * asked for permission: the first recording asks.
 */
export interface TranscriptionAvailability {
  available: boolean;
  reason?: string | undefined;
  permission?: "not-determined" | undefined;
}

/** One captured utterance: mono PCM samples and the rate they were captured at. */
export interface SpeechTranscribeRequest { samples: Float32Array | readonly number[]; sampleRate: number }

/** The renderer-visible bridge a desktop shell exposes under a host-owned global name. */
export interface SpeechBridge {
  isAvailable(): Promise<TranscriptionAvailability>;
  transcribe(args: SpeechTranscribeRequest): Promise<TranscriptionResult>;
  /** Live words while the key is held. Absent where the shell cannot provide them. */
  openStream?: OpenTranscriptionStream;
}

/** Encoded browser audio and the format actually produced by the recording device API. */
export interface EncodedAudioTranscriptionRequest { bytes: Uint8Array; mimeType: string }

/** Host-owned transcription policy for encoded clips. No provider is selected by Voice. */
export interface EncodedAudioTranscriber {
  transcribe(request: EncodedAudioTranscriptionRequest): Promise<TranscriptionResult>;
}

/** A preload bridge for encoded clips. The renderer names the provider the main process must use. */
export interface EncodedAudioBridge {
  transcribe(request: EncodedAudioTranscriptionRequest & { provider: string }): Promise<TranscriptionResult>;
}
