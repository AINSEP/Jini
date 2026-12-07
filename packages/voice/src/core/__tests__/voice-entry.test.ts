import { describe, expect, it } from "vitest";
import {
  describePushToTalkIndicator,
  INITIAL_PUSH_TO_TALK_STATE,
  nextPushToTalkState,
  resolveSpaceHoldKeyDown,
  SPACE_HOLD_TO_TALK_MS,
  SPACE_KEY,
} from "../../index.js";

describe("framework-free voice entry", () => {
  it("exports both the default Space gesture and the push-to-talk machine", () => {
    expect(SPACE_HOLD_TO_TALK_MS).toBe(450);
    expect(resolveSpaceHoldKeyDown({
      key: " ", holdKey: SPACE_KEY, isComposing: false, phase: "released", draft: "",
    })).toBe("arm");

    const pending = nextPushToTalkState(INITIAL_PUSH_TO_TALK_STATE, { type: "start" });
    const cancelled = nextPushToTalkState(pending, { type: "stop" });
    const settled = nextPushToTalkState(cancelled, { type: "mic-granted" });
    expect(cancelled.status).toBe("cancelling");
    expect(settled).toEqual(INITIAL_PUSH_TO_TALK_STATE);
    expect(describePushToTalkIndicator(settled).isRecording).toBe(false);
  });
});
