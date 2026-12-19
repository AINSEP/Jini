import type { PushToTalkCapture, VoiceInputSource } from "../contracts/capture.js";
import type { TranscriptionResult } from "../contracts/speech-transcription.js";
import { DEFAULT_DURATION_MS, VoiceCaptureError } from "./capture-support.js";

interface RecognitionResult {
  readonly isFinal: boolean;
  readonly 0?: { readonly transcript: string };
}

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { results: ArrayLike<RecognitionResult> }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type Recognizer = new () => BrowserSpeechRecognition;
type Outcome = { result: TranscriptionResult } | { error: VoiceCaptureError };

function browserRecognizer(): Recognizer | undefined {
  const browser = globalThis as typeof globalThis & {
    SpeechRecognition?: Recognizer;
    webkitSpeechRecognition?: Recognizer;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

function finalText(results: ArrayLike<RecognitionResult>): string {
  // The browser reports the accumulated results. Rebuild from final entries to avoid duplicates.
  return Array.from(results, result => result.isFinal ? result[0]?.transcript.trim() : undefined)
    .filter(Boolean).join(" ");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

function startRecognition(recognition: BrowserSpeechRecognition, onDurationLimit?: () => void) {
  const ready = deferred<VoiceCaptureError | undefined>();
  const finished = deferred<Outcome>();
  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let text = "";
  const startedAt = performance.now();

  function finish(outcome: Outcome): void {
    ended = true;
    clearTimeout(timer);
    recognition.onstart = recognition.onend = recognition.onerror = recognition.onresult = null;
    // A browser can end or report an error before the microphone start event.
    ready.resolve("error" in outcome ? outcome.error : new VoiceCaptureError("empty-recording"));
    finished.resolve(outcome);
  }

  const stop = () => {
    // The engine can finish on its own while the key is still held.
    if (!ended) recognition.stop();
  };
  recognition.onstart = () => {
    ready.resolve(undefined);
    timer = setTimeout(onDurationLimit ?? stop, DEFAULT_DURATION_MS);
  };
  recognition.onresult = event => { text = finalText(event.results); };
  recognition.onend = () => finish({ result: { text, elapsedMs: performance.now() - startedAt } });
  recognition.onerror = event => {
    // The no-speech event is a valid empty transcription.
    if (event.error === "no-speech") return;
    finish({ error: new VoiceCaptureError("recording-failed") });
  };

  function cancel(): void {
    // Terminal engines no longer own a microphone and must not be aborted again.
    if (ended) return;
    finish({ error: new VoiceCaptureError("capture-cancelled") });
    recognition.abort();
  }

  return { ready: ready.promise, finished: finished.promise, stop, cancel, finish };
}

function createCapture(Constructor: Recognizer | undefined, language: string | undefined): PushToTalkCapture {
  let session: ReturnType<typeof startRecognition> | undefined;
  let cancelled = false;
  let stopping = false;

  return {
    async start({ onDurationLimit }: Parameters<PushToTalkCapture["start"]>[0] = {}) {
      // A hold owns one recognizer instance for its entire lifetime.
      if (session || cancelled) throw new VoiceCaptureError("capture-already-started");
      // Browser support can disappear between the availability probe and the hold.
      if (!Constructor) throw new VoiceCaptureError("capture-unavailable");
      const recognition = new Constructor();
      recognition.lang = language ?? "";
      recognition.continuous = true;
      recognition.interimResults = false;
      session = startRecognition(recognition, onDurationLimit);
      try {
        recognition.start();
      } catch (cause) {
        const error = new VoiceCaptureError("recording-failed", { cause });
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
