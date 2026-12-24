import { describe, expect, it } from "vitest";
import { redactSecretShapes } from "../redaction/secrets-only.js";
import { redactText } from "../redaction.js";

const shapes = (text: string): string => redactSecretShapes({ text, policy: {} }).text;

describe("values beside a secret's name that are not secrets", () => {
  it.each(["password: true", "password=false;", "password=null done"])("both text passes keep %j", (text) => {
    expect(redactText({ text })).toBe(text);
    expect(shapes(text)).toBe(text);
  });

  it.each(["const token = getToken(x)", "let secret = await vault.read(id);"])("keeps the call in %j", (text) => {
    expect(shapes(text)).toBe(text);
  });

  it("still masks what only looks like them", () => {
    expect(redactText({ text: "password=trueblue42" })).not.toContain("trueblue42");
    expect(shapes("password=nullable9x")).not.toContain("nullable9x");
    expect(shapes("password = hunter(two)")).not.toContain("hunter");
  });
});
