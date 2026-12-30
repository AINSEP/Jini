import { describe, expect, it } from "vitest";

import { SPACE_HOLD_TO_TALK_MS } from "../space-hold-config.js";

describe("SPACE_HOLD_TO_TALK_MS", () => {
  // History, from when the hold was 450 ms and armed only on an empty draft:
    // The owner originally asked for a 4-second hold. Four seconds before every utterance is far
    // slower than push-to-talk anywhere else, and the emptiness gate (not a long wait) is what
    // makes the gesture safe. Asserted so a future retune stays in the intended band rather than
    // silently drifting back.
  it("is 300 ms unless the host sets another duration", () => {
    expect(SPACE_HOLD_TO_TALK_MS).toBe(300);
  });
});
