import { describe, expect, it } from "vitest";
import * as diagnostics from "../index.js";

describe("@jini-ai/observability/support-bundle barrel", () => {
  it("re-exports the text redaction and path masking functions", () => {
    expect(typeof diagnostics.redactText).toBe("function");
    expect(typeof diagnostics.maskLocalPaths).toBe("function");
  });
});
