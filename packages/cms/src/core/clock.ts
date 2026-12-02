import type { Clock, IsoClock } from "@jini-ai/core/primitives";

/** Adapts an ISO-string clock to {@link Clock}; a `Clock` passes through unchanged.
 * @complexity O(1); each `nowMs()` parses one ISO string. */
export function toMsClock({ clock }: { clock: Clock | IsoClock }, _optional: Record<string, never> = {}): Clock {
  return "nowMs" in clock ? clock : { nowMs: () => Date.parse(clock.nowIso()) };
}

