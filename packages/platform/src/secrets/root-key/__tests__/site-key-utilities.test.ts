import assert from "node:assert/strict";
import { test } from "vitest";
import { fingerprintSiteKeyHex, parseSiteKeyHex } from "../../index.js";
import { isNoSiteKeyError } from "../ordered-keyring.js";

// Utility contract cases moved from the host's keyring suites.
test("recognizes both no-site-key errors without treating other failures as missing keys", () => {
  assert.equal(isNoSiteKeyError({ error: new Error("no site key") }), true);
  assert.equal(isNoSiteKeyError({ error: new Error("no site key: none of the configured sources resolved (env)") }), true);
  assert.equal(isNoSiteKeyError({ error: new Error("site key is corrupted") }), false);
  assert.equal(isNoSiteKeyError({ error: "no site key" }), false);
});

test("fingerprintSiteKeyHex preserves the SHA-256 stamp of decoded site key bytes", () => {
  // SHA-256(32 bytes of 0xaa) starts with e0e77a507412; pin the persisted site-meta contract.
  assert.equal(fingerprintSiteKeyHex({ hex: "aa".repeat(32) }), "e0e77a507412");
});

test("pin: parseSiteKeyHex trims surrounding whitespace and reports digits for a rejection", () => {
  assert.deepEqual(parseSiteKeyHex({ raw: `  ${"ab".repeat(32)}\n` }), { ok: true, hex: "ab".repeat(32) });
  assert.deepEqual(parseSiteKeyHex({ raw: "abcde" }), { ok: false, reason: "odd-length", hexDigits: 5 });
});
