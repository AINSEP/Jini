/**
 * @file The two knobs the host hands to Jini's hold-to-talk decision rules: which composer key the
 * gesture is bound to and how long it must be held. The decision logic itself lives in
 * `@jini-ai/chat/react/features/voice-input/space-hold-rules`.
 * That path was retired when the rules and these defaults moved together to Voice.
 */

/**
 * How long space must be held before the microphone opens, unless the host sets `holdMs`.
 *
 * Tuned to the low end of ordinary push-to-talk engagement (a few hundred ms): long enough that a
 * normal space keystroke does not trip it, short enough that the operator is not waiting on the
 * gesture before every utterance. The microphone is never opened before this elapses.
 */
export const SPACE_HOLD_TO_TALK_MS = 300;

/** The composer key the gesture is bound to. */
export const SPACE_KEY = " ";
