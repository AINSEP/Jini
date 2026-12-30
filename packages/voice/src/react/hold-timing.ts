/**
 * @file Reports how long one hold took to start, so a slow start can be traced to the gesture or to
 * the microphone. Durations and closed outcome codes only: never audio, transcript text, device
 * names or anything read from a caught error.
 */
import type { VOICE_CAPTURE_FAILURES } from "../core/voice-capture-failures.js";

export type VoiceHoldOutcome =
  | "recording"
  | "released-before-recording"
  | "microphone-open-failed"
  | keyof typeof VOICE_CAPTURE_FAILURES;

export interface VoiceHoldTiming {
  /** From the key or button press to the hold engaging. Zero for controls that engage on press. */
  pressToEngageMs: number;
  /** From engaging to recording. Present only when `outcome` is `"recording"`. */
  engageToRecordingMs?: number;
  outcome: VoiceHoldOutcome;
}

interface HoldTimingInput {
  /** `performance.now()` at the press, when the control engages later than the press. */
  pressedAt: number | undefined;
  report: (timing: VoiceHoldTiming) => void;
}

/** Call at engage time. The returned function reports the first outcome it is given, once. */
export function startHoldTiming({ pressedAt, report }: HoldTimingInput): (outcome: VoiceHoldOutcome) => void {
  const engagedAt = performance.now();
  const pressToEngageMs = Math.max(0, engagedAt - (pressedAt ?? engagedAt));
  let reported = false;
  return (outcome) => {
    if (reported) return;
    reported = true;
    const recording = outcome === "recording" ? { engageToRecordingMs: performance.now() - engagedAt } : {};
    report({ pressToEngageMs, ...recording, outcome });
  };
}
