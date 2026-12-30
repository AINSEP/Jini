import { VoiceCaptureError } from "../core/voice-capture-failures.js";

export const DEFAULT_DURATION_MS = 60_000;

export { VoiceCaptureError };

export function supportsMicrophone(): boolean {
  return typeof globalThis.navigator?.mediaDevices?.getUserMedia === "function";
}

export function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}
