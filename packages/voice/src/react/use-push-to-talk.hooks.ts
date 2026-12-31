import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { VoiceInputSource } from "../contracts/capture.js";
import type { TranscriptionAvailability } from "../contracts/speech-transcription.js";
import { describePushToTalkIndicator, type MicFailure, type PushToTalkIndicator } from "../core/push-to-talk-state.js";
import type { HoldPreview } from "./composer-preview.js";
import type { VoiceHoldTiming } from "./hold-timing.js";
import { createPushToTalkSession, initialPushToTalkSnapshot, type HoldActions, type HoldInput } from "./push-to-talk-session.js";
import { checkedStartTimeout, MICROPHONE_START_TIMEOUT_MS } from "./microphone-start-limit.js";
import {
  describeVoiceUnavailability,
  type VoiceUnavailabilityOptions,
} from "./voice-unavailability.js";

/**
 * Orchestrates the push-to-talk gesture: probes the explicit source and drives the same pure
 * state machine from pointer input or hold-space. It wires the reducer to an injected capture,
 * rather than opening a microphone itself.
 */
export interface UsePushToTalkOptions {
  /** The host selects the capture and recognizer, or supplies null if none is configured. */
  source: VoiceInputSource | null;
  /** Receives the non-empty transcript without sending or replacing the composer's draft. */
  onTranscript: (text: string) => void;
  /**
   * How long a hold waits for the microphone to open. Defaults to 15 seconds; `Infinity` waits
   * without limit. Time spent on the browser's permission question is not counted.
   */
  startTimeoutMs?: number | undefined;
  /** Called once per engaged hold, when its start settles or the hold ends first. */
  onHoldTiming?: ((timing: VoiceHoldTiming) => void) | undefined;
}

interface AvailabilityView {
  /** null during the probe, so the UI doesn't flash a temporary unavailability reason. */
  available: boolean | null;
  /** Operator-facing copy only when unavailable. */
  unavailableReason: string | undefined;
}

export interface PushToTalkController extends AvailabilityView, HoldActions {
  indicator: PushToTalkIndicator;
  /** Set while the indicator shows that the microphone did not open. */
  micFailure?: MicFailure | undefined;
  /** Why the last hold failed, until the next one starts. */
  failureReason?: string | undefined;
}

/**
 * Splits the probe's raw availability record into the two values the UI actually consumes.
 * The invariant is no reason while probing and no reason once available.
 */
export function describeAvailability(
  { availability }: { availability: TranscriptionAvailability | null },
  options: VoiceUnavailabilityOptions = {},
): AvailabilityView {
  if (availability === null) return { available: null, unavailableReason: undefined };
  if (availability.available) return { available: true, unavailableReason: undefined };
  return { available: false, unavailableReason: describeVoiceUnavailability({ reason: availability.reason }, options) };
}

// In the browser, retire the old session at commit time. A promise can settle before
// passive effect cleanup, which would otherwise be too late to prevent a stale insertion.
const useSessionCommitEffect = typeof document === "undefined" ? useEffect : useLayoutEffect;

/** Memoize the source (for example, a source built from a bridge) so rerenders retain the active hold. */
export function usePushToTalk(
  { source, onTranscript, onHoldTiming, startTimeoutMs = MICROPHONE_START_TIMEOUT_MS }: UsePushToTalkOptions,
  options: VoiceUnavailabilityOptions & {
    /** Shows the words heard during each hold. `PushToTalkMicButton` supplies the composer one. */
    createPreview?: (() => HoldPreview | undefined) | undefined;
  } = {},
): PushToTalkController {
  // Hold the complete probe record so the unavailable affordance can say WHY it is off.
  const [snapshot, setSnapshot] = useState(() => initialPushToTalkSnapshot(source));
  const active = useRef<ReturnType<typeof createPushToTalkSession> | null>(null);
  const transcript = useRef(onTranscript);

  // Read at each hold, so changing it never tears down a live session.
  const startLimit = useRef(startTimeoutMs);
  const checked = checkedStartTimeout({ startTimeoutMs });

  useSessionCommitEffect(() => { transcript.current = onTranscript; }, [onTranscript]);
  useSessionCommitEffect(() => { startLimit.current = checked; }, [checked]);
  const timing = useRef(onHoldTiming);
  useSessionCommitEffect(() => { timing.current = onHoldTiming; }, [onHoldTiming]);
  const preview = useRef(options.createPreview);
  useSessionCommitEffect(() => { preview.current = options.createPreview; }, [options.createPreview]);
  useSessionCommitEffect(() => {
    const session = createPushToTalkSession({
      source, publish: setSnapshot, deliver: (text) => transcript.current(text), startTimeoutMs: () => startLimit.current,
      onHoldTiming: (measured) => timing.current?.(measured), createPreview: () => preview.current?.(),
    });
    active.current = session;
    void session.probe();
    // Closing or moving the dock runs no pointer handler, so teardown discards any mic capture.
    return () => {
      active.current = null;
      session.dispose();
    };
  }, [source]);

  const startHold = useCallback((input?: HoldInput) => active.current?.startHold(input) ?? false, []);
  const endHold = useCallback((input?: HoldInput) => active.current?.endHold(input), []);
  const cancelHold = useCallback((input?: HoldInput) => active.current?.cancelHold(input), []);
  const visible = snapshot.source === source ? snapshot : initialPushToTalkSnapshot(source);
  return {
    ...describeAvailability({ availability: visible.availability }, options),
    indicator: describePushToTalkIndicator(visible.state),
    micFailure: visible.state.micFailure,
    failureReason: visible.state.errorReason,
    startHold,
    endHold,
    cancelHold,
  };
}
