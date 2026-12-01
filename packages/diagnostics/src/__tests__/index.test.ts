import { describe, expect, it } from "vitest";
import * as diagnostics from "../index.js";

describe("@jini-ai/diagnostics barrel", () => {
  it("re-exports text redaction", () => {
    expect(typeof diagnostics.redactText).toBe("function");
  });
});
