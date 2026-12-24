import { redactSecrets } from "@jini-ai/core/redaction";
import { describe, expect, it } from "vitest";
import { redactBundleTextInTurns, redactText } from "../redaction.js";

describe("redactBundleTextInTurns", () => {
  // Each value sits after something a rule reads across white space, where a piece must not end.
  it.each(["password:\n  hunter2xyz", "Authorization: Bearer\nabcdefgh1234", "token:    abcd1234"])(
    "matches both passes done in one go for %j at every place a piece can end",
    async (value) => {
      for (let shift = 0; shift < 80; shift += 3) {
        const text = `${"word ".repeat(6)}${"p".repeat(shift)} ${value} at /Users/sam/app done\n`;
        const whole = redactText({ text: redactSecrets({ input: text }) }, { username: "sam" });
        expect(await redactBundleTextInTurns({ text }, { username: "sam", pieceChars: 40 })).toBe(whole);
      }
    },
  );
});
