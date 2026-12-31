import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import type { PushToTalkCapture, VoiceInputSource } from "../contracts/capture.js";
import type { TranscriptionAvailability, TranscriptionResult } from "../contracts/speech-transcription.js";
import { DEFAULT_DURATION_MS, VoiceCaptureError } from "./capture-support.js";

interface RecognitionResult {
  readonly isFinal: boolean;
  readonly 0?: { readonly transcript: string };
}

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { results: ArrayLike<RecognitionResult> }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

interface OnDeviceRequest { langs: string[]; processLocally: true }
type PackStatus = "available" | "downloadable" | "downloading" | "unavailable";
type Recognizer = (new () => BrowserSpeechRecognition) & {
  available?: (request: OnDeviceRequest) => Promise<PackStatus>;
  install?: (request: OnDeviceRequest) => Promise<boolean>;
};
type Outcome = { result: TranscriptionResult } | { error: VoiceCaptureError };
type CaptureCallbacks = NonNullable<Parameters<PushToTalkCapture["start"]>[0]>;

const logger = createConsoleLogger({ prefix: "[voice]" });

function browserRecognizer(): Recognizer | undefined {
  const browser = globalThis as typeof globalThis & {
    SpeechRecognition?: Recognizer;
    webkitSpeechRecognition?: Recognizer;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

const MAX_PREVIEW_CHARS = 20_000;

function heardText(results: ArrayLike<RecognitionResult>): string {
  // The browser reports the accumulated results. Rebuild from final entries to avoid duplicates.
  // An entry still interim has no final one yet and holds words only it has, so it is read too.
  return Array.from(results, result => result[0]?.transcript ?? "").join(" ").replace(/\s+/g, " ").trim();
}

/** A host's preview callback must never cost the person their recording. */
function reportPreview(onPreview: ((text: string) => void) | undefined, text: string): void {
  try {
    onPreview?.(text.slice(0, MAX_PREVIEW_CHARS));
  } catch (error) {
    // The thrown value can quote the words, so only its class is logged.
    logger.error({ message: "The voice preview callback failed" }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

// Every error code of the Web Speech specification, plus the DOMException name some engines send.
// "no-speech" is handled before this: silence is an empty transcription. "bad-grammar" and
// "phrases-not-supported" answer settings never made here, so they stay with the general failure.
const RECOGNITION_FAILURES: Readonly<Record<string, VoiceCaptureError["code"]>> = {
  "aborted": "capture-cancelled",
  "audio-capture": "microphone-unavailable",
  "bad-grammar": "recording-failed",
  "language-not-supported": "browser-language-unavailable",
  "network": "speech-service-unreachable",
  "not-allowed": "microphone-access-denied",
  "NotAllowedError": "microphone-access-denied",
  "phrases-not-supported": "recording-failed",
  "service-not-allowed": "recognition-service-denied",
};

function recognitionFailure(error: string): VoiceCaptureError {
  const code = Object.hasOwn(RECOGNITION_FAILURES, error) ? RECOGNITION_FAILURES[error]! : "recording-failed";
  return new VoiceCaptureError(code, { cause: error });
}

function startRecognition(recognition: BrowserSpeechRecognition, { onDurationLimit, onPreview }: CaptureCallbacks) {
  const ready = deferred<VoiceCaptureError | undefined>();
  const finished = deferred<Outcome>();
  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let text = "";
  let atRelease = "";
  const startedAt = performance.now();

  function finish(outcome: Outcome): void {
    ended = true;
    clearTimeout(timer);
    recognition.onstart = recognition.onend = recognition.onerror = recognition.onresult = null;
    // A browser can end or report an error before the microphone start event.
    // Still unresolved only if the engine never started, which is not the person's doing.
    ready.resolve("error" in outcome ? outcome.error : new VoiceCaptureError("microphone-did-not-start"));
    finished.resolve(outcome);
  }

  const stop = () => {
    atRelease = text;
    // The engine can finish on its own while the key is still held.
    if (!ended) recognition.stop();
  };
  recognition.onstart = () => {
    ready.resolve(undefined);
    timer = setTimeout(onDurationLimit ?? stop, DEFAULT_DURATION_MS);
  };
  recognition.onresult = event => {
    text = heardText(event.results);
    reportPreview(onPreview, text);
  };
  recognition.onend = () => {
    // Some engines drop unfinished entries on stop instead of finalizing them.
    const dropped = text === "" || `${atRelease} `.startsWith(`${text} `);
    finish({ result: { text: dropped && atRelease ? atRelease : text, elapsedMs: performance.now() - startedAt } });
  };
  recognition.onerror = event => {
    // The no-speech event is a valid empty transcription.
    if (event.error === "no-speech") return;
    finish({ error: recognitionFailure(event.error) });
  };

  function cancel(): void {
    // Terminal engines no longer own a microphone and must not be aborted again.
    if (ended) return;
    finish({ error: new VoiceCaptureError("capture-cancelled") });
    recognition.abort();
  }

  return { ready: ready.promise, finished: finished.promise, stop, cancel, finish };
}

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

function createCapture(Constructor: Recognizer | undefined, language: string | undefined, onDevice = false): PushToTalkCapture {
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
      session = startRecognition(recognition, callbacks);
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
    createCapture: () => createCapture(browserRecognizer(), language),
  };
}

export interface OnDeviceVoiceSource extends VoiceInputSource {
  /** Downloads the language pack if the browser offers one. Call it from a user gesture. */
  prepare(): Promise<TranscriptionAvailability>;
}

const PACK_REASONS: Record<Exclude<PackStatus, "available">, string> = {
  downloadable: "browser-language-pack-required",
  downloading: "browser-language-pack-required",
  unavailable: "browser-language-unavailable",
};

function supportsOnDevice(Constructor: Recognizer): boolean {
  return typeof Constructor.available === "function" && "processLocally" in new Constructor();
}

async function onDeviceAvailability(request: OnDeviceRequest): Promise<TranscriptionAvailability> {
  const Constructor = browserRecognizer();
  if (!Constructor) return { available: false, reason: "capture-unavailable" };
  if (!supportsOnDevice(Constructor)) return { available: false, reason: "browser-on-device-unsupported" };
  const status = await Constructor.available!(request);
  return status === "available" ? { available: true } : { available: false, reason: PACK_REASONS[status] };
}

/**
 * Web Speech restricted to on-device recognition. A browser that cannot promise that, or lacks the
 * language pack, is reported unavailable; there is no fall-back to a server.
 */
export function createOnDeviceWebSpeechVoiceSource(
  { language = globalThis.navigator?.language || "en-US" }: { language?: string } = {},
): OnDeviceVoiceSource {
  const request: OnDeviceRequest = { langs: [language], processLocally: true };
  return {
    isAvailable: () => onDeviceAvailability(request),
    createCapture: () => createCapture(browserRecognizer(), language, true),
    async prepare() {
      const before = await onDeviceAvailability(request);
      if (before.reason !== "browser-language-pack-required") return before;
      const install = browserRecognizer()?.install;
      if (!install || !await install.call(browserRecognizer(), request)) return before;
      return onDeviceAvailability(request);
    },
  };
}
