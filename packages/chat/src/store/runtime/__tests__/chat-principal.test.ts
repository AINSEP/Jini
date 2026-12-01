import { describe, expect, it } from "vitest";

import { hashSessionKey } from "../chat-principal.js";

describe("hashSessionKey", () => {
  it("returns the sha256 hex digest of the raw session key", () => {
    const key = "raw-cookie-value";
    expect(hashSessionKey({ sessionKey: key })).toBe("9d566b131ff2087e4202a460d96b2db8686f941fdbae1aea6cba83c1f030dc5b");
  });

  it("is deterministic for the same input", () => {
    expect(hashSessionKey({ sessionKey: "same-key" })).toBe(hashSessionKey({ sessionKey: "same-key" }));
  });

  it("produces different digests for different inputs", () => {
    expect(hashSessionKey({ sessionKey: "key-a" })).not.toBe(hashSessionKey({ sessionKey: "key-b" }));
  });
});
