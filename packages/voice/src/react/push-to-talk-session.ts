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
import { voiceCaptureFailureCopy } from "../core/voice-capture-failures.js";
import { NO_VOICE_SOURCE_REASON } from "./voice-unavailability.js";

export interface PushToTalkSnapshot {
  source: VoiceInputSource | null;
  availability: TranscriptionAvailability | null;
  state: PushToTalkState;
}

export interface HoldActions {
  startHold(): void;
  endHold(): void;
  cancelHold(): void;
}

interface Session extends HoldActions {
  probe(): Promise<void>;
  dispose(): void;
}

interface Attempt {
  capture: PushToTalkCapture;
  cancelled: boolean;
}

const logger = createConsoleLogger({ prefix: "[voice]" });
function logVoiceFailure({ message, error }: { message: string; error: unknown }): void {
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

export function microphoneFailure(error: unknown): string {
  // DOM exceptions can come from an iframe or another realm; match only the known error names.
  const name = error !== null && typeof error === "object" && "name" in error ? error.name : undefined;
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

/** A discarded hold's transcript is unwanted; report failures because capture cleanup may also have failed. */
async function discard(attempt: Attempt): Promise<void> {
  if (attempt.cancelled) return;
  attempt.cancelled = true;
  try {
    await attempt.capture.cancel();
  } catch (error) {
    logVoiceFailure({ message: "Could not discard voice capture", error });
  }
}

type StartOutcome = Extract<PushToTalkEvent, { type: "mic-granted" | "mic-denied" }>;

async function startCapture({ capture, onDurationLimit }: { capture: PushToTalkCapture; onDurationLimit: () => void }): Promise<StartOutcome> {
  try {
    await capture.start({ onDurationLimit });
    return { type: "mic-granted" };
  } catch (error) {
    return { type: "mic-denied", reason: microphoneFailure(error) };
  }
}

type FinishOutcome =
  | { event: { type: "transcript-ready" }; text: string }
  | { event: { type: "transcribe-failed"; reason: string } };

async function finishCapture(capture: PushToTalkCapture): Promise<FinishOutcome> {
  try {
    return { event: { type: "transcript-ready" }, text: (await capture.stopAndTranscribe()).text };
  } catch (error) {
    logVoiceFailure({ message: "Could not transcribe voice recording", error });
    return { event: { type: "transcribe-failed", reason: voiceCaptureFailureCopy(error) ?? TRANSCRIPTION_FAILED } };
  }
}

function insertTranscript(deliver: (text: string) => void, text: string): void {
  if (text.trim().length === 0) return;
  try {
    deliver(text);
  } catch (error) {
    logVoiceFailure({ message: "Could not insert voice transcript", error });
  }
}

interface SessionInput {
  source: VoiceInputSource | null;
  publish: (snapshot: PushToTalkSnapshot) => void;
  deliver: (text: string) => void;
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
}

function createStarter({ memory, source, endHold }: SessionInputForStart): () => void {
  const { getSnapshot, transition, getAttempt, setAttempt } = memory;

  async function settleStart(attempt: Attempt): Promise<void> {
    // A timer from a cancelled or replaced capture must never release the new one.
    const onDurationLimit = (): void => {
      if (getAttempt() === attempt && getSnapshot().state.status === "recording") endHold();
    };
    const outcome = await startCapture({ capture: attempt.capture, onDurationLimit });
    if (getAttempt() !== attempt) return;
    transition(outcome);
    // A hold released while permission was open landed in cancelling, not recording. The
    // cancellation requested at release owns cleanup even if the permission reply arrives later.
    if (getSnapshot().state.status !== "recording") {
      setAttempt(null);
      void discard(attempt);
    }
  }

  function startHold(): void {
    const { availability, state } = getSnapshot();
    if (source === null || availability?.available !== true) return;
    if (state.status !== "idle" && state.status !== "error") return;
    transition({ type: "start" });
    try {
      const attempt = { capture: source.createCapture(), cancelled: false };
      setAttempt(attempt);
      void settleStart(attempt);
    } catch (error) {
      transition({ type: "mic-denied", reason: microphoneFailure(error) });
    }
  }

  return startHold;
}

function createReleaser({ memory, deliver }: { memory: SessionMemory; deliver: SessionInput["deliver"] }): ReleaseAttempt {
  const { getSnapshot, transition, getAttempt, setAttempt } = memory;

  async function finish(attempt: Attempt): Promise<void> {
    const outcome = await finishCapture(attempt.capture);
    if (getAttempt() !== attempt) return;
    setAttempt(null);
    transition(outcome.event);
    if ("text" in outcome) insertTranscript(deliver, outcome.text);
    else void discard(attempt);
  }

  function cancelHold(): void {
    const attempt = getAttempt();
    if (!attempt) return;
    transition({ type: "cancel" });
    // Pending permission must settle before another prompt can open. Other cancellations can
    // retire the attempt immediately, so any in-flight transcript can no longer be inserted.
    if (getSnapshot().state.status !== "cancelling") setAttempt(null);
    void discard(attempt);
  }

  function endHold(): void {
    const attempt = getAttempt();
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
export function createPushToTalkSession({ source, publish, deliver }: SessionInput): Session {
  const memory = createSessionMemory({ source, publish });
  const releaser = createReleaser({ memory, deliver });
  const startHold = createStarter({ memory, source, endHold: releaser.endHold });
  let disposed = false;

  async function probe(): Promise<void> {
    publish(memory.getSnapshot());
    if (source === null) return;
    const availability = await checkAvailability(source);
    if (!disposed) memory.setAvailability(availability);
  }

  function dispose(): void {
    disposed = true;
    const pending = memory.getAttempt();
    // Keep late recognition and permission results from updating the new source or composer.
    memory.setAttempt(null);
    if (pending) void discard(pending);
  }

  return { startHold, ...releaser, probe, dispose };
}
