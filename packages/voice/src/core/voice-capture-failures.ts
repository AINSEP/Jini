export const VOICE_CAPTURE_FAILURES = {
  "browser-language-pack-downloading": "The speech language pack is still downloading. Try again in a moment.",
  "browser-language-pack-required": "The speech language pack has not been downloaded yet.",
  "browser-language-unavailable": "Speech recognition is not available for this language.",
  "browser-on-device-unsupported": "This browser cannot guarantee on-device speech recognition.",
  "capture-already-started": "This microphone session has already started. Start a new recording.",
  "capture-already-stopped": "This microphone recording has already stopped. Start a new recording.",
  "capture-cancelled": "The microphone recording was cancelled and discarded.",
  "capture-unavailable": "This browser does not support microphone recording.",
  "dictation-interrupted": "Dictation stopped early. The words heard so far were kept.",
  "empty-recording": "No audio was captured. Hold the microphone button while speaking.",
  "invalid-recording-limits": "Use positive whole-number recording limits within the browser timer range.",
  "microphone-access-denied": "Microphone access was denied. Allow microphone access and try again.",
  "microphone-did-not-start": "The microphone did not start. Check which microphone your browser is using, and that the browser is allowed to use it in your computer's privacy settings.",
  "microphone-start-timeout": "The microphone did not open. Check which microphone your browser is using, and that the browser is allowed to use it in your computer's privacy settings.",
  "microphone-unavailable": "No working microphone was found. Connect one, or choose another in your computer's sound settings, then try again.",
  "recognition-service-denied": "The browser blocked the selected speech recognition service.",
  "recording-failed": "The browser could not record from this microphone. Check microphone access and try again.",
  "recording-too-large": "The microphone recording is too large. Try a shorter recording.",
  "recording-type-unknown": "The browser did not identify the recording format. Try a different browser.",
  "speech-helper-unavailable": "The speech helper is not ready. Reinstall the app, or install Apple's command line tools, then try again.",
  "speech-language-unsupported": "This Mac has no speech recognizer for this language. Choose a different language.",
  "speech-on-device-unavailable": "On-device dictation is not installed. Turn on Dictation in System Settings › Keyboard, then try again.",
  "speech-permission-denied": "Speech recognition is not allowed for this app. Turn it on in System Settings › Privacy & Security › Speech Recognition, then try again.",
  "speech-permission-not-answered": "Speech recognition permission has not been given yet. Answer the macOS permission question, then record again.",
  "speech-permission-restricted": "Speech recognition is restricted on this Mac. Ask whoever manages this Mac to allow it.",
  "speech-service-unreachable": "The speech service could not be reached. Check your internet connection and try again.",
  "speech-timed-out": "Speech recognition took too long. Try a shorter recording.",
} as const;

export type VoiceCaptureFailureCode = keyof typeof VOICE_CAPTURE_FAILURES;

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

/**
 * A speech failure that crossed a process boundary keeps only its message, so it is recognised by
 * the fixed sentence in it. Only the sentence from this table is returned, never the message.
 */
export function bridgedSpeechFailureCode(error: unknown): VoiceCaptureFailureCode | undefined {
  if (!(error instanceof Error)) return undefined;
  return (Object.keys(VOICE_CAPTURE_FAILURES) as VoiceCaptureFailureCode[])
    .find(code => code.startsWith("speech-") && error.message.includes(VOICE_CAPTURE_FAILURES[code]));
}

export function bridgedSpeechFailureCopy(error: unknown): string | undefined {
  const code = bridgedSpeechFailureCode(error);
  return code && VOICE_CAPTURE_FAILURES[code];
}

export function captureFailureCode(error: unknown): VoiceCaptureFailureCode | undefined {
  return voiceCaptureFailureCode(error) ?? bridgedSpeechFailureCode(error);
}
