/**
 * @file The limits of one live recording stream, shared by every transport that carries one.
 */

/** Most samples one audio message of a live stream carries: over a second at 48 kHz. */
export const MAX_STREAM_CHUNK_SAMPLES = 65_536;
export const MAX_PARTIAL_CHARS = 20_000;
/** A recording with no audio or release for this long is dropped. */
export const STREAM_IDLE_TIMEOUT_MS = 15_000;
// Audio captured while the recognizer was still starting arrives at once, so a minute is allowed
// in hand. After that, twice real time.
const BURST_SECONDS = 60;
// A tiny message costs the main process as much to handle as this many samples.
const MIN_CHARGE = 256;

export interface StreamBudget {
  readonly sampleRate: number;
  readonly startedAt: number;
  samples: number;
  charged: number;
}

/** Charges the message to the stream's budget; false once it has sent more than a person could. */
export function withinStreamBudget(budget: StreamBudget, { length, maxSamples, now }: { length: number; maxSamples: number; now: number }): boolean {
  budget.samples += length;
  budget.charged += Math.max(length, MIN_CHARGE);
  const seconds = BURST_SECONDS + (2 * (now - budget.startedAt)) / 1000;
  return budget.samples <= maxSamples && budget.charged <= budget.sampleRate * seconds;
}
