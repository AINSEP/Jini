import { describe, expect, expectTypeOf, it } from "vitest";
import { redactJsonValue } from "../redaction.js";

describe("redaction object arguments", () => {
  it("requires an object input", () => {
    expectTypeOf(redactJsonValue).parameter(0).toEqualTypeOf<{ value: unknown }>();
  });

  it("redacts nested arrays without mutating source values", () => {
    const value = [{ token: "first" }, { nested: [{ password: "second" }] }];
    expect(redactJsonValue({ value })).toEqual([{ token: "[REDACTED]" }, { nested: [{ password: "[REDACTED]" }] }]);
    expect(value[0]?.token).toBe("first");
  });
});
