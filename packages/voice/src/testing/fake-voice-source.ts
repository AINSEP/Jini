/**
 * @file A voice source that needs no microphone and no person, for tests of what a host does with
 * one. Imported only from `@jini-ai/voice/testing`; no production entry reaches it.
 */
import type { PushToTalkCapture, VoiceInputSource } from "../contracts/capture.js";
import { VoiceCaptureError, type VOICE_CAPTURE_FAILURES } from "../core/voice-capture-failures.js";

export interface FakeVoiceSourceOptions {
  /** Returned by every released recording. */
  transcript?: string;
  /** Reported in order through `onPreview` once the microphone is open, as words being heard. */
  previews?: readonly string[];
  /** The wait before each preview. */
  previewIntervalMs?: number;
  /** How long the microphone takes to open. */
  openDelayMs?: number;
  /** The microphone never opens, as with a stuck device. */
  neverOpens?: boolean;
  /** The microphone fails to open with this code. */
  failWith?: keyof typeof VOICE_CAPTURE_FAILURES;
}

function createFakeCapture({ transcript, previews, previewIntervalMs, openDelayMs, neverOpens, failWith }:
  Required<Omit<FakeVoiceSourceOptions, "failWith">> & Pick<FakeVoiceSourceOptions, "failWith">): PushToTalkCapture {
  let abandon = (): void => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  function hear(onPreview: ((text: string) => void) | undefined, index = 0): void {
    const text = previews[index];
    if (text === undefined || !onPreview) return;
    timer = setTimeout(() => {
      onPreview(text);
      hear(onPreview, index + 1);
    }, previewIntervalMs);
  }
  return {
    start: ({ onPreview } = {}) => new Promise<void>((resolve, reject) => {
      if (neverOpens) return;
      timer = setTimeout(() => {
        if (failWith) {
          reject(new VoiceCaptureError(failWith));
          return;
        }
        resolve();
        hear(onPreview);
      }, openDelayMs);
      abandon = () => {
        clearTimeout(timer);
        reject(new VoiceCaptureError("capture-cancelled"));
      };
    }),
    stopAndTranscribe: async () => {
      clearTimeout(timer);
      return { text: transcript, elapsedMs: 0 };
    },
    cancel: async () => abandon(),
  };
}

export function createFakeVoiceSource(
  { transcript = "", previews = [], previewIntervalMs = 0, openDelayMs = 0, neverOpens = false, failWith }: FakeVoiceSourceOptions = {},
): VoiceInputSource {
  return {
    isAvailable: async () => ({ available: true }),
    createCapture: () => createFakeCapture({ transcript, previews, previewIntervalMs, openDelayMs, neverOpens, ...(failWith ? { failWith } : {}) }),
  };
}
