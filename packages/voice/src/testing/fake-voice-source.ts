/**
 * @file A voice source that needs no microphone and no person, for tests of what a host does with
 * one. Imported only from `@jini-ai/voice/testing`; no production entry reaches it.
 */
import { VoiceCaptureError } from "../browser/capture-support.js";
import type { PushToTalkCapture, VoiceInputSource } from "../contracts/capture.js";
import type { VOICE_CAPTURE_FAILURES } from "../core/voice-capture-failures.js";

export interface FakeVoiceSourceOptions {
  /** Returned by every released recording. */
  transcript?: string;
  /** How long the microphone takes to open. */
  openDelayMs?: number;
  /** The microphone never opens, as with a stuck device. */
  neverOpens?: boolean;
  /** The microphone fails to open with this code. */
  failWith?: keyof typeof VOICE_CAPTURE_FAILURES;
}

function createFakeCapture({ transcript, openDelayMs, neverOpens, failWith }: Required<Omit<FakeVoiceSourceOptions, "failWith">>
  & Pick<FakeVoiceSourceOptions, "failWith">): PushToTalkCapture {
  let abandon = (): void => {};
  return {
    start: () => new Promise<void>((resolve, reject) => {
      if (neverOpens) return;
      const timer = setTimeout(() => (failWith ? reject(new VoiceCaptureError(failWith)) : resolve()), openDelayMs);
      abandon = () => {
        clearTimeout(timer);
        reject(new VoiceCaptureError("capture-cancelled"));
      };
    }),
    stopAndTranscribe: async () => ({ text: transcript, elapsedMs: 0 }),
    cancel: async () => abandon(),
  };
}

export function createFakeVoiceSource(
  { transcript = "", openDelayMs = 0, neverOpens = false, failWith }: FakeVoiceSourceOptions = {},
): VoiceInputSource {
  return {
    isAvailable: async () => ({ available: true }),
    createCapture: () => createFakeCapture({ transcript, openDelayMs, neverOpens, ...(failWith ? { failWith } : {}) }),
  };
}
