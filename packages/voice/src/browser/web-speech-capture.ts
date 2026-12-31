import type { PushToTalkCapture, VoiceInputSource, VoiceReadinessSource } from "../contracts/capture.js";
import type { TranscriptionAvailability } from "../contracts/speech-transcription.js";
import { VoiceCaptureError } from "./capture-support.js";
import { createOnDeviceReadiness, installOnFirstGesture, type OnDeviceReadiness } from "./on-device-readiness.js";
import { browserRecognizer, type BrowserSpeechRecognition, type OnDeviceRequest, type Recognizer } from "./web-speech-recognizer.js";
import { startRecognition, type CaptureCallbacks, type Diagnose } from "./web-speech-session.js";

function createRecognition(Constructor: Recognizer, language: string | undefined, onDevice: boolean): BrowserSpeechRecognition {
  const recognition = new Constructor();
  // Assigning an unknown property would be ignored and audio could reach a server.
  if (onDevice && !("processLocally" in recognition)) throw new VoiceCaptureError("browser-on-device-unsupported");
  if (onDevice) recognition.processLocally = true;
  recognition.lang = language ?? "";
  recognition.continuous = true;
  recognition.interimResults = true;
  return recognition;
}

function createCapture(
  { language }: { language: string | undefined },
  { onDevice = false, diagnose }: { onDevice?: boolean; diagnose?: Diagnose } = {},
): PushToTalkCapture {
  const Constructor = browserRecognizer();
  let session: ReturnType<typeof startRecognition> | undefined;
  let cancelled = false;
  let stopping = false;

  return {
    async start(callbacks: CaptureCallbacks = {}) {
      // A hold owns one recognizer instance for its entire lifetime.
      if (session || cancelled) throw new VoiceCaptureError("capture-already-started");
      // Browser support can disappear between the availability probe and the hold.
      if (!Constructor) throw new VoiceCaptureError("capture-unavailable");
      const recognition = createRecognition(Constructor, language, onDevice);
      session = startRecognition({ recognition, callbacks }, { diagnose });
      try {
        recognition.start();
      } catch (cause) {
        const error = cause instanceof DOMException && cause.name === "NotAllowedError"
          ? new VoiceCaptureError("microphone-access-denied", { cause })
          : new VoiceCaptureError("recording-failed", { cause });
        session.finish({ error });
        throw error;
      }
      const error = await session.ready;
      if (error) throw error;
    },
    async stopAndTranscribe() {
      // Only one caller may request finalization of this hold.
      if (stopping) throw new VoiceCaptureError("capture-already-stopped");
      // A cancelled or unstarted hold cannot be reused to deliver a transcript.
      if (cancelled || !session) throw new VoiceCaptureError("capture-cancelled");
      stopping = true;
      session.stop();
      const outcome = await session.finished;
      // Caller cancellation can race the browser's final event.
      if (cancelled) throw new VoiceCaptureError("capture-cancelled");
      if ("error" in outcome) throw outcome.error;
      return outcome.result;
    },
    async cancel() {
      cancelled = true;
      session?.cancel();
    },
  };
}

/** Opt in to browser-managed Web Speech recognition. The browser chooses the recognition service. */
export function createWebSpeechVoiceSource({ language }: { language?: string } = {}): VoiceInputSource {
  return {
    async isAvailable() {
      return browserRecognizer() ? { available: true } : { available: false, reason: "capture-unavailable" };
    },
    createCapture: () => createCapture({ language }),
  };
}

export interface OnDeviceVoiceSource extends VoiceInputSource {
  /** Whether it can run now, for a host that shows the download. */
  readonly readiness: VoiceReadinessSource;
  /** Downloads the language pack if the browser offers one. Call it from a user gesture. */
  prepare(): Promise<TranscriptionAvailability>;
}

/** Browsers report `language-not-supported` for a pack that is only missing, too. */
function diagnoseMissingPack(readiness: OnDeviceReadiness): Diagnose {
  return async failure => {
    if (failure.code !== "browser-language-unavailable") return failure;
    const { reason } = await readiness.availability();
    const code = reason === "browser-language-pack-required" || reason === "browser-language-pack-downloading" ? reason : undefined;
    return code ? new VoiceCaptureError(code, { cause: failure.cause }) : failure;
  };
}

/**
 * Web Speech restricted to on-device recognition. A browser that cannot promise that, or lacks the
 * language pack, is reported unavailable; there is no fall-back to a server. The pack is installed on
 * the person's first click or key press unless `autoInstall` is false. `allowHeadless` lets a test
 * probe a headless browser, which crashes Chromium's headless shell.
 */
export function createOnDeviceWebSpeechVoiceSource(
  { language = globalThis.navigator?.language || "en-US", autoInstall = true, allowHeadless = false }:
  { language?: string; autoInstall?: boolean; allowHeadless?: boolean } = {},
): OnDeviceVoiceSource {
  const request: OnDeviceRequest = { langs: [language], processLocally: true };
  const readiness = createOnDeviceReadiness({ request }, { allowHeadless });
  if (autoInstall) installOnFirstGesture({ readiness });
  return {
    readiness: { getState: readiness.getState, subscribe: readiness.subscribe },
    isAvailable: readiness.availability,
    createCapture: () => createCapture({ language }, { onDevice: true, diagnose: diagnoseMissingPack(readiness) }),
    async prepare() {
      const before = await readiness.availability();
      if (before.reason !== "browser-language-pack-required") return before;
      await readiness.install();
      return readiness.availability();
    },
  };
}
