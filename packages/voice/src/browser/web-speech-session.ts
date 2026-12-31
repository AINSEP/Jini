/**
 * @file One hold's recognition. A browser may end its session while the key is still held, so it is
 * started again and the words of every session are joined.
 */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import type { PushToTalkCapture } from "../contracts/capture.js";
import type { TranscriptionResult } from "../contracts/speech-transcription.js";
import { DEFAULT_DURATION_MS, VoiceCaptureError } from "./capture-support.js";
import type { BrowserSpeechRecognition, RecognitionResult } from "./web-speech-recognizer.js";

type Outcome = { result: TranscriptionResult } | { error: VoiceCaptureError };
export type CaptureCallbacks = NonNullable<Parameters<PushToTalkCapture["start"]>[0]>;
/** Gives a failure a more exact cause than the browser's error code carries. */
export type Diagnose = (failure: VoiceCaptureError) => Promise<VoiceCaptureError>;

const logger = createConsoleLogger({ prefix: "[voice]" });

const MAX_PREVIEW_CHARS = 20_000;
/** A session this short that heard nothing new counts towards giving up. */
const QUICK_END_MS = 1_000;
const MAX_QUICK_RESTARTS = 3;

function heardText(results: ArrayLike<RecognitionResult>): string {
  // The browser reports the accumulated results. Rebuild from final entries to avoid duplicates.
  // An entry still interim has no final one yet and holds words only it has, so it is read too.
  return Array.from(results, result => result[0]?.transcript ?? "").join(" ").replace(/\s+/g, " ").trim();
}

/** A host's preview callback must never cost the person their recording. */
// The same holds for the interruption callback.
function reportToHost(name: string, call: () => void): void {
  try {
    call();
  } catch (error) {
    // The thrown value can quote the words, so only its class is logged.
    logger.error({ message: `The voice ${name} callback failed` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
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

/** The words of all sessions of one hold, and when to stop starting new ones. */
function createTranscript() {
  let earlier = "";
  let current = "";
  let quickEnds = 0;
  let sessionStartedAt = performance.now();
  let heardThisSession = false;
  const text = () => [earlier, current].filter(Boolean).join(" ");
  return {
    text,
    /** The hold's result: `atRelease` is what had been heard when the key came up. */
    outcome({ atRelease, startedAt }: { atRelease: string; startedAt: number }): Outcome {
      const heard = text();
      // Some engines drop unfinished entries on stop instead of finalizing them.
      const dropped = heard === "" || `${atRelease} `.startsWith(`${heard} `);
      return { result: { text: dropped && atRelease ? atRelease : heard, elapsedMs: performance.now() - startedAt } };
    },
    hear(results: ArrayLike<RecognitionResult>) {
      current = heardText(results);
      heardThisSession ||= current !== "";
      return text();
    },
    /** Keeps this session's words; false when sessions keep ending at once. */
    nextSession(): boolean {
      const quick = !heardThisSession && performance.now() - sessionStartedAt < QUICK_END_MS;
      quickEnds = quick ? quickEnds + 1 : 0;
      earlier = text();
      current = "";
      heardThisSession = false;
      sessionStartedAt = performance.now();
      return quickEnds <= MAX_QUICK_RESTARTS;
    },
  };
}

export function startRecognition(
  { recognition, callbacks: { onDurationLimit, onPreview, onInterrupted } }: { recognition: BrowserSpeechRecognition; callbacks: CaptureCallbacks },
  { diagnose }: { diagnose?: Diagnose | undefined } = {},
) {
  const ready = deferred<VoiceCaptureError | undefined>();
  const finished = deferred<Outcome>();
  const transcript = createTranscript();
  let ended = false;
  let started = false;
  let released = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let atRelease = "";
  const startedAt = performance.now();
  const detach = () => { recognition.onstart = recognition.onend = recognition.onerror = recognition.onresult = null; };

  function finish(outcome: Outcome): void {
    ended = true;
    clearTimeout(timer);
    detach();
    // A browser can end or report an error before the microphone start event.
    // Still unresolved only if the engine never started, which is not the person's doing.
    ready.resolve("error" in outcome ? outcome.error : new VoiceCaptureError("microphone-did-not-start"));
    finished.resolve(outcome);
  }

  const words = (): Outcome => transcript.outcome({ atRelease, startedAt });

  /** Recognition cannot go on while the key is still held. */
  function interrupt(failure: VoiceCaptureError): void {
    reportToHost("interruption", () => onInterrupted?.(failure));
  }

  function settleFailure(failure: VoiceCaptureError): void {
    // A cancel can arrive while the cause is still being looked up.
    if (ended) return;
    const midHold = started && !released;
    // Words already heard are worth more than the error that ended the session.
    finish(midHold && transcript.text() !== "" ? words() : { error: failure });
    if (midHold) interrupt(failure);
  }

  function restarted(): boolean {
    if (!transcript.nextSession()) return false;
    try {
      recognition.start();
      return true;
    } catch (error) {
      logger.warn({ message: "Speech recognition could not be started again" }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
      return false;
    }
  }

  const stop = () => {
    released = true;
    atRelease = transcript.text();
    // The engine can finish on its own while the key is still held.
    if (!ended) recognition.stop();
  };
  recognition.onstart = () => {
    if (started) return;
    started = true;
    ready.resolve(undefined);
    // One limit for the whole hold, however many sessions it takes.
    timer = setTimeout(onDurationLimit ?? stop, DEFAULT_DURATION_MS);
  };
  recognition.onresult = event => {
    const text = transcript.hear(event.results);
    reportToHost("preview", () => onPreview?.(text.slice(0, MAX_PREVIEW_CHARS)));
  };
  recognition.onend = () => {
    // An engine can still deliver `end` for a session that was cancelled.
    if (ended) return;
    const midHold = started && !released;
    if (midHold && restarted()) return;
    finish(words());
    if (midHold) interrupt(new VoiceCaptureError("dictation-interrupted"));
  };
  recognition.onerror = event => {
    // The no-speech event is a valid empty transcription.
    if (event.error === "no-speech") return;
    const failure = recognitionFailure(event.error);
    if (!diagnose) {
      settleFailure(failure);
      return;
    }
    detach();
    void diagnose(failure).then(settleFailure, () => settleFailure(failure));
  };

  function cancel(): void {
    // Terminal engines no longer own a microphone and must not be aborted again.
    if (ended) return;
    finish({ error: new VoiceCaptureError("capture-cancelled") });
    recognition.abort();
  }

  return { ready: ready.promise, finished: finished.promise, stop, cancel, finish };
}
