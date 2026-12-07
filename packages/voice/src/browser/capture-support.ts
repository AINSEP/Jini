import { VOICE_CAPTURE_FAILURES } from "../core/voice-capture-failures.js";

export const DEFAULT_DURATION_MS = 60_000;

export class VoiceCaptureError extends Error {
  constructor(readonly code: keyof typeof VOICE_CAPTURE_FAILURES, options: ErrorOptions = {}) {
    super(VOICE_CAPTURE_FAILURES[code], options);
    this.name = "VoiceCaptureError";
  }
}

export function supportsMicrophone(): boolean {
  return typeof globalThis.navigator?.mediaDevices?.getUserMedia === "function";
}

export function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}
