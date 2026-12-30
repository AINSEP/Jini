export const VOICE_CAPTURE_FAILURES = {
  "browser-language-unavailable": "Speech recognition is not available for this language.",
  "browser-on-device-unsupported": "This browser cannot guarantee on-device speech recognition.",
  "capture-already-started": "This microphone session has already started. Start a new recording.",
  "capture-already-stopped": "This microphone recording has already stopped. Start a new recording.",
  "capture-cancelled": "The microphone recording was cancelled and discarded.",
  "capture-unavailable": "This browser does not support microphone recording.",
  "empty-recording": "No audio was captured. Hold the microphone button while speaking.",
  "invalid-recording-limits": "Use positive whole-number recording limits within the browser timer range.",
  "microphone-access-denied": "Microphone access was denied. Allow microphone access and try again.",
  "microphone-did-not-start": "The microphone did not start. Check which microphone your browser is using, and that the browser is allowed to use it in your computer's privacy settings.",
  "microphone-start-timeout": "The microphone did not open. Check which microphone your browser is using, and that the browser is allowed to use it in your computer's privacy settings.",
  "recognition-service-denied": "The browser blocked the selected speech recognition service.",
  "recording-failed": "The browser could not record from this microphone. Check microphone access and try again.",
  "recording-too-large": "The microphone recording is too large. Try a shorter recording.",
  "recording-type-unknown": "The browser did not identify the recording format. Try a different browser.",
} as const;

type VoiceCaptureFailureCode = keyof typeof VOICE_CAPTURE_FAILURES;

export class VoiceCaptureError extends Error {
  constructor(readonly code: keyof typeof VOICE_CAPTURE_FAILURES, options: ErrorOptions = {}) {
    super(VOICE_CAPTURE_FAILURES[code], options);
    this.name = "VoiceCaptureError";
  }
}

/** Trust only known codes and fixed copy, even when errors cross a realm or an adapter. */
export function voiceCaptureFailureCode(error: unknown): VoiceCaptureFailureCode | undefined {
  if (error === null || typeof error !== "object" || !("code" in error)) return undefined;
  const { code } = error;
  if (typeof code !== "string" || !Object.hasOwn(VOICE_CAPTURE_FAILURES, code)) return undefined;
  return code as VoiceCaptureFailureCode;
}

export function voiceCaptureFailureCopy(error: unknown): string | undefined {
  const code = voiceCaptureFailureCode(error);
  return code === undefined ? undefined : VOICE_CAPTURE_FAILURES[code];
}
