const failures = {
  "capture-already-started": "This microphone session has already started. Start a new recording.",
  "capture-cancelled": "The microphone recording was cancelled and discarded.",
  "capture-unavailable": "This browser does not support microphone recording.",
  "empty-recording": "No audio was captured. Hold the microphone button while speaking.",
  "invalid-recording-limits": "Use positive whole-number recording limits within the browser timer range.",
  "recording-failed": "The browser could not record from this microphone. Check microphone access and try again.",
  "recording-too-large": "The microphone recording exceeded the size limit. Try a shorter recording.",
  "recording-type-unknown": "The browser did not identify the recording format. Try a different browser.",
} as const;

export class VoiceCaptureError extends Error {
  constructor(readonly code: keyof typeof failures, options: ErrorOptions = {}) {
    super(failures[code], options);
    this.name = "VoiceCaptureError";
  }
}

export function supportsMicrophone(): boolean {
  return typeof globalThis.navigator?.mediaDevices?.getUserMedia === "function";
}

export function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}
