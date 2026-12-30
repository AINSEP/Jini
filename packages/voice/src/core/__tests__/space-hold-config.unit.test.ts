import { describe, expect, it } from "vitest";

import { SPACE_HOLD_TO_TALK_MS } from "../space-hold-config.js";

describe("SPACE_HOLD_TO_TALK_MS", () => {
  it("is 300 ms unless the host sets another duration", () => {
    expect(SPACE_HOLD_TO_TALK_MS).toBe(300);
  });
});
