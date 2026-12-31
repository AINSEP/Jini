import { formatIncidentCopy, UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import type { PushToTalkCapture, VoiceInputSource } from "../contracts/capture.js";
import type { TranscriptionAvailability } from "../contracts/speech-transcription.js";
import {
  INITIAL_PUSH_TO_TALK_STATE,
  nextPushToTalkState,
  type PushToTalkEvent,
  type PushToTalkState,
} from "../core/push-to-talk-state.js";
import { transcriptionWaitMs } from "../core/transcription-wait.js";
import {
  bridgedSpeechFailureCopy, VOICE_CAPTURE_FAILURES, voiceCaptureFailureCode, voiceCaptureFailureCopy,
} from "../core/voice-capture-failures.js";
import type { HoldPreview } from "./composer-preview.js";
import { startHoldTiming, type VoiceHoldOutcome, type VoiceHoldTiming } from "./hold-timing.js";
import { MICROPHONE_START_TIMEOUT_MS, startMicrophoneLimit } from "./microphone-start-limit.js";
import { NO_VOICE_SOURCE_REASON } from "./voice-unavailability.js";

export interface PushToTalkSnapshot {
  source: VoiceInputSource | null;
  availability: TranscriptionAvailability | null;
  state: PushToTalkState;
}

/** Names the control holding the mic, for example "pointer" or "space". `object &` keeps a handler
 *  typed to accept this usable directly as a DOM event handler. */
export type HoldInput = object & {
  readonly trigger?: string | undefined;
  readonly pointerId?: number | undefined;
  /** `performance.now()` at the key or button press, when the hold engages later than the press. */
  readonly pressedAt?: number | undefined;
};

export interface HoldActions {
  startHold(input?: HoldInput): boolean;
  /** Ignored when both this call and the start name a trigger, and they differ. */
  endHold(input?: HoldInput): void;
  cancelHold(input?: HoldInput): void;
}

interface Session extends HoldActions {
  probe(): Promise<void>;
  dispose(): void;
}

interface Attempt {
  capture: PushToTalkCapture;
  cancelled: boolean;
  trigger?: string | undefined;
  pointerId?: number | undefined;
  stopWaiting?: () => void;
  stopStartLimit?: () => void;
  reportStart?: (outcome: VoiceHoldOutcome) => void;
  preview?: HoldPreview | undefined;
  recordingSince?: number;
  /** Why recording ended while still held, shown once its words are in. */
  interrupted?: string;
}

const logger = createConsoleLogger({ prefix: "[voice]" });
/** Takes only the closed failure code, so nothing from the caught value can reach the log. */
function logCaptureFailure(code: keyof typeof VOICE_CAPTURE_FAILURES): void {
  logger.error({ message: VOICE_CAPTURE_FAILURES[code] }, { meta: { code } });
}
function logVoiceFailure({ message, error }: { message: string; error: unknown }): void {
  const failure = voiceCaptureFailureCode(error);
  if (failure !== undefined) {
    logCaptureFailure(failure);
    return;
  }
  logger.error({ message }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

const TRANSCRIPTION_FAILED = "The recording could not be transcribed. Try recording again.";

export function initialPushToTalkSnapshot(source: VoiceInputSource | null): PushToTalkSnapshot {
  return {
    source,
    availability: source === null ? { available: false, reason: NO_VOICE_SOURCE_REASON } : null,
    state: INITIAL_PUSH_TO_TALK_STATE,
  };
}

function errorName(error: unknown): unknown {
  // DOM exceptions can come from an iframe or another realm; match only the known error names.
  return error !== null && typeof error === "object" && "name" in error ? error.name : undefined;
}

export function microphoneFailure(error: unknown): string {
  const name = errorName(error);
  if (name === "NotAllowedError") {
    return "Microphone access was denied. Allow microphone access and try again.";
  }
  if (name === "NotFoundError") {
    return "No microphone was found. Connect a microphone and try again.";
  }
  return voiceCaptureFailureCopy(error) ?? "Could not open the microphone. Check your microphone settings and try again.";
}

async function checkAvailability(source: VoiceInputSource): Promise<TranscriptionAvailability> {
  try {
    return await source.isAvailable();
  } catch (error) {
    logVoiceFailure({ message: "Could not check voice input availability", error });
    return { available: false, reason: "availability-check-failed" };
  }
}

/** The composer is host markup, so showing words in it can throw. The recording goes on. */
function safePreview<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch (error) {
    logVoiceFailure({ message: "Could not show the voice preview", error });
    return undefined;
  }
}

/** A discarded hold's transcript is unwanted; report failures because capture cleanup may also have failed. */
async function discard(attempt: Attempt): Promise<void> {
  if (attempt.cancelled) return;
  attempt.cancelled = true;
  // A no-op once the start settled, so only a hold that ended first is reported from here.
  attempt.reportStart?.("released-before-recording");
  attempt.stopStartLimit?.();
  attempt.stopWaiting?.();
  safePreview(() => attempt.preview?.discard());
  await cancelCapture(attempt.capture);
}

async function cancelCapture(capture: PushToTalkCapture): Promise<void> {
  try {
    await capture.cancel();
  } catch (error) {
    logVoiceFailure({ message: "Could not discard voice capture", error });
  }
}

type StartFailure = Extract<PushToTalkEvent, { type: "mic-denied" }> & { code: VoiceHoldOutcome };
type StartOutcome = Extract<PushToTalkEvent, { type: "mic-granted" }> | StartFailure;

/** Both ways of failing to open the microphone report here: logged redacted, and classified. */
function micOpenFailed(error: unknown): StartFailure {
  const denied = errorName(error) === "NotAllowedError"
    || (error !== null && typeof error === "object" && "code" in error && error.code === "microphone-access-denied");
  logVoiceFailure({ message: denied ? "Could not open the microphone: permission denied" : "Could not open the microphone", error });
  const code = voiceCaptureFailureCode(error) ?? (denied ? "microphone-access-denied" : "microphone-open-failed");
  return { type: "mic-denied", reason: microphoneFailure(error), micFailure: denied ? "permission-denied" : "open-failed", code };
}

interface StartCaptureInput {
  attempt: Attempt;
  onDurationLimit: () => void;
  onPreview: (text: string) => void;
  onInterrupted: (failure: Error) => void;
  timeoutMs: number;
}

function startCapture({ attempt, onDurationLimit, onPreview, onInterrupted, timeoutMs }: StartCaptureInput): Promise<StartOutcome> {
  return new Promise((resolve) => {
    let expired = false;
    const stopLimit = startMicrophoneLimit({ ms: timeoutMs, onExpire: () => {
      expired = true;
      resolve(micOpenFailed({ code: "microphone-start-timeout" }));
    } });
    attempt.stopStartLimit = stopLimit;
    // The async wrapper turns a host capture's synchronous throw into a rejection.
    void (async () => attempt.capture.start({ onDurationLimit, onPreview, onInterrupted }))().then(() => {
      stopLimit();
      // A microphone that opens after the limit must not stay on. Releasing needs no second call:
      // `cancel` already covers a pending acquisition.
      if (expired) void cancelCapture(attempt.capture);
      resolve({ type: "mic-granted" });
    }, (error: unknown) => {
      stopLimit();
      // The limit already reported this attempt; its late rejection is the cancellation we asked for.
      if (!expired) resolve(micOpenFailed(error));
    });
  });
}

type FinishOutcome =
  | { event: { type: "transcript-ready" }; text: string }
  | { event: { type: "transcribe-failed"; reason: string } };


function transcriptionFailure(error: unknown): string {
  const captureCopy = voiceCaptureFailureCopy(error);
  if (captureCopy !== undefined) return captureCopy;
  // Wrapped transport failures can contain sensitive details. Extract only the incident ID.
  const reference = error instanceof Error
    ? error.message.match(/(?<![\w-])ERR-[A-F0-9]{4}(?:-[A-F0-9]{4}){3}(?![\w-])/i)?.[0]?.toUpperCase()
    : undefined;
  return formatIncidentCopy({
    message: bridgedSpeechFailureCopy(error) ?? TRANSCRIPTION_FAILED,
    reference: reference === UNAVAILABLE_ERROR_ID ? undefined : reference,
  });
}

async function transcribe(capture: PushToTalkCapture): Promise<FinishOutcome> {
  try {
    return { event: { type: "transcript-ready" }, text: (await capture.stopAndTranscribe()).text };
  } catch (error) {
    logVoiceFailure({ message: "Could not transcribe voice recording", error });
    return { event: { type: "transcribe-failed", reason: transcriptionFailure(error) } };
  }
}

async function finishCapture(attempt: Attempt): Promise<FinishOutcome> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<FinishOutcome>(resolve => {
    const stopWaiting = () => resolve({ event: { type: "transcribe-failed", reason: "Transcription timed out. Try again." } });
    const recordingMs = attempt.recordingSince === undefined ? 0 : performance.now() - attempt.recordingSince;
    timeout = setTimeout(stopWaiting, transcriptionWaitMs({ recordingMs }));
    // Cancellation retires the attempt and releases the timer even if the provider never replies.
    attempt.stopWaiting = stopWaiting;
  });
  try {
    return await Promise.race([transcribe(attempt.capture), deadline]);
  } finally {
    clearTimeout(timeout);
    delete attempt.stopWaiting;
  }
}

function insertTranscript(deliver: (text: string) => void, text: string, preview?: HoldPreview): void {
  // An empty result keeps any words already shown.
  if (text.trim().length === 0) return;
  const rest = safePreview(() => preview?.settle(text)) ?? text;
  if (rest.trim().length === 0) return;
  try {
    deliver(rest);
  } catch (error) {
    logVoiceFailure({ message: "Could not insert voice transcript", error });
  }
}

interface SessionInput {
  source: VoiceInputSource | null;
  publish: (snapshot: PushToTalkSnapshot) => void;
  deliver: (text: string) => void;
  /** Read at each hold. Defaults to {@link MICROPHONE_START_TIMEOUT_MS}. */
  startTimeoutMs?: () => number;
  onHoldTiming?: (timing: VoiceHoldTiming) => void;
  /** Called at each hold, before the microphone opens. */
  createPreview?: () => HoldPreview | undefined;
}

type ReleaseAttempt = Pick<HoldActions, "endHold" | "cancelHold">;

interface SessionMemory {
  getSnapshot(): PushToTalkSnapshot;
  transition(event: PushToTalkEvent): void;
  getAttempt(): Attempt | null;
  setAttempt(attempt: Attempt | null): void;
}

/** Record state synchronously so two input events in one React batch cannot allocate two captures. */
function createSessionMemory({ source, publish }: Pick<SessionInput, "source" | "publish">): SessionMemory & {
  setAvailability(availability: TranscriptionAvailability | null): void;
} {
  let snapshot = initialPushToTalkSnapshot(source);
  let active: Attempt | null = null;
  return {
    getSnapshot: () => snapshot,
    transition: (event) => {
      snapshot = { ...snapshot, state: nextPushToTalkState(snapshot.state, event) };
      publish(snapshot);
    },
    setAvailability: (availability) => {
      snapshot = { ...snapshot, availability };
      publish(snapshot);
    },
    getAttempt: () => active,
    setAttempt: (attempt) => { active = attempt; },
  };
}

interface SessionInputForStart {
  memory: SessionMemory;
  source: VoiceInputSource | null;
  endHold: HoldActions["endHold"];
  startTimeoutMs: () => number;
  onHoldTiming: (timing: VoiceHoldTiming) => void;
  createPreview: () => HoldPreview | undefined;
}

/** A host's measurement callback must never cost the person their recording. */
function reportTiming(onHoldTiming: (timing: VoiceHoldTiming) => void, timing: VoiceHoldTiming): void {
  try {
    onHoldTiming(timing);
  } catch (error) {
    logVoiceFailure({ message: "Could not report voice hold timing", error });
  }
}

function createStarter({ memory, source, endHold, startTimeoutMs, onHoldTiming, createPreview }: SessionInputForStart): HoldActions["startHold"] {
  const { getSnapshot, transition, getAttempt, setAttempt } = memory;

  async function settleStart(attempt: Attempt): Promise<void> {
    // A timer from a cancelled or replaced capture must never release the new one.
    const onDurationLimit = (): void => {
      if (getAttempt() === attempt && getSnapshot().state.status === "recording") endHold();
    };
    const onPreview = (text: string): void => {
      if (getAttempt() === attempt && !attempt.cancelled) safePreview(() => attempt.preview?.show(text));
    };
    const onInterrupted = (failure: Error): void => {
      if (getAttempt() !== attempt || getSnapshot().state.status !== "recording") return;
      attempt.interrupted = voiceCaptureFailureCopy(failure) ?? VOICE_CAPTURE_FAILURES["dictation-interrupted"];
      endHold();
    };
    const outcome = await startCapture({ attempt, onDurationLimit, onPreview, onInterrupted, timeoutMs: startTimeoutMs() });
    if (getAttempt() !== attempt) return;
    attempt.reportStart?.(outcome.type === "mic-granted" ? "recording" : outcome.code);
    attempt.recordingSince = performance.now();
    transition(outcome);
    // A hold released while permission was open landed in cancelling, not recording. The
    // cancellation requested at release owns cleanup even if the permission reply arrives later.
    if (getSnapshot().state.status !== "recording") {
      setAttempt(null);
      void discard(attempt);
    }
  }

  function startHold(input?: HoldInput): boolean {
    const { availability, state } = getSnapshot();
    if (source === null || availability?.available !== true) return false;
    // A released permission attempt no longer owns the next gesture.
    if (!["idle", "error", "cancelling"].includes(state.status)) return false;
    setAttempt(null);
    transition({ type: "start" });
    const reportStart = startHoldTiming({ pressedAt: input?.pressedAt, report: (timing) => reportTiming(onHoldTiming, timing) });
    try {
      const attempt: Attempt = {
        capture: source.createCapture(), cancelled: false, trigger: input?.trigger, pointerId: input?.pointerId, reportStart,
        preview: safePreview(createPreview),
      };
      setAttempt(attempt);
      void settleStart(attempt);
    } catch (error) {
      const failure = micOpenFailed(error);
      reportStart(failure.code);
      transition(failure);
    }
    return true;
  }

  return startHold;
}

function hasDifferentOwner<T>(input: T | undefined, current: T | undefined): boolean {
  return input !== undefined && current !== undefined && input !== current;
}

function createReleaser({ memory, deliver }: { memory: SessionMemory; deliver: SessionInput["deliver"] }): ReleaseAttempt {
  const { getSnapshot, transition, getAttempt, setAttempt } = memory;

  async function finish(attempt: Attempt): Promise<void> {
    const outcome = await finishCapture(attempt);
    if (getAttempt() !== attempt) return;
    setAttempt(null);
    transition(outcome.event);
    if ("text" in outcome) {
      insertTranscript(deliver, outcome.text, attempt.preview);
      if (attempt.interrupted !== undefined) transition({ type: "interrupted", reason: attempt.interrupted });
      return;
    }
    // A failed transcription keeps the words already heard, as ordinary text.
    delete attempt.preview;
    void discard(attempt);
  }

  function ownedAttempt(input: HoldInput | undefined): Attempt | null {
    const attempt = getAttempt();
    const otherTrigger = hasDifferentOwner(input?.trigger, attempt?.trigger);
    const otherPointer = hasDifferentOwner(input?.pointerId, attempt?.pointerId);
    return otherTrigger || otherPointer ? null : attempt;
  }

  function cancelHold(input?: HoldInput): void {
    const attempt = ownedAttempt(input);
    if (!attempt) return;
    transition({ type: "cancel" });
    // A pending grant can settle the resting indicator until a new hold takes ownership.
    if (getSnapshot().state.status !== "cancelling") setAttempt(null);
    void discard(attempt);
  }

  function endHold(input?: HoldInput): void {
    const attempt = ownedAttempt(input);
    if (!attempt) return;
    const { status } = getSnapshot().state;
    if (status === "requesting-mic") {
      transition({ type: "stop" });
      void discard(attempt);
      return;
    }
    if (status !== "recording") return;
    transition({ type: "stop" });
    void finish(attempt);
  }

  return { endHold, cancelHold };
}

/** One session per committed source. Its probe, start and release can settle independently. */
export function createPushToTalkSession(
  { source, publish, deliver, startTimeoutMs = () => MICROPHONE_START_TIMEOUT_MS,
    onHoldTiming = () => {}, createPreview = () => undefined }: SessionInput,
): Session {
  const memory = createSessionMemory({ source, publish });
  const releaser = createReleaser({ memory, deliver });
  const startHold = createStarter({ memory, source, endHold: releaser.endHold, startTimeoutMs, onHoldTiming, createPreview });
  let disposed = false;

  let probes = 0;
  let unsubscribe: (() => void) | undefined;

  async function check(): Promise<void> {
    if (source === null) return;
    probes += 1;
    const probed = probes;
    const availability = await checkAvailability(source);
    // Only the newest answer counts: a download can finish while an older one is still in flight.
    if (!disposed && probed === probes) memory.setAvailability(availability);
  }

  async function probe(): Promise<void> {
    publish(memory.getSnapshot());
    unsubscribe ??= source?.readiness?.subscribe(() => void check());
    await check();
  }

  function dispose(): void {
    disposed = true;
    unsubscribe?.();
    const pending = memory.getAttempt();
    // Keep late recognition and permission results from updating the new source or composer.
    memory.setAttempt(null);
    if (!pending) return;
    const { preview } = pending;
    delete pending.preview;
    // Dispose runs inside React's commit, where a controlled textarea would take the old value
    // back. Remove the preview once the commit is over.
    queueMicrotask(() => safePreview(() => preview?.discard()));
    void discard(pending);
  }

  return { startHold, ...releaser, probe, dispose };
}
