import { expect, it } from "vitest";
import { UnusableRootKeyError, parseRootKeyHex } from "../../keyring.env.js";
import { createSiteKeyringCopy } from "../site-keyring-copy.js";
import { createSiteKeyringErrors } from "../site-keyring-errors.js";
import type { SiteKeySource } from "../material.js";

const copy = createSiteKeyringCopy({ envVarName: "OTHER_SITE_KEY", refusalPrefix: "Another host refuses" });
const errors = createSiteKeyringErrors({
  copy, UnusableSiteKeyError: UnusableRootKeyError,
  describeSource: source => `the site key file at ${source.path}`,
});
const refusal = "Another host refuses to derive any key material from it rather than sealing under a shortened or empty key.";
const notHex = 'it contains characters that are not hex digits (only 0-9 and a-f are allowed; a "0x" prefix, whitespace inside the value, or a base64 or PEM body all fail this)';

// These exact diagnostic cases came from the host's keyring boundary pins. Values are synthetic.
function rejected(required: { raw: string; source: SiteKeySource }, _optional = {}) {
  const rejection = parseRootKeyHex({ raw: required.raw });
  if (rejection.ok) throw new Error("Expected unusable fixture key material");
  return errors.unusableSiteKeyError({ source: required.source, rejection });
}

function warning({ subject }: { subject: string }, _optional = {}) {
  return ` IMPORTANT: anything this site sealed while ${subject} was in place was sealed under key material derived from these same bytes, ` +
    "not from a real 32-byte key, so those stored credentials are not protected as intended — with empty or very short material the derived key is computable from published constants. " +
    "Replacing or regenerating the key will NOT restore them; it will make them unreadable. " +
    "Do not overwrite, delete or regenerate this key until you have decided what to do with the credentials already stored.";
}

it.each([
  { raw: "private-not-hex", detail: notHex, reason: "not-hex", recovery: "" },
  { raw: "abc", detail: "it has an odd number of hex digits (3), so it does not describe whole bytes — usually a partial write or a truncated copy", reason: "odd-length", recovery: "" },
  { raw: "abcd", detail: "it is 2 bytes (4 hex digits); a site key must be at least 32 bytes (64 hex digits) — usually a truncated copy", reason: "too-short", recovery: warning({ subject: "this value" }) },
])("preserves the env $reason refusal without exposing material", ({ raw, detail, reason, recovery }) => {
  const error = rejected({ raw, source: { kind: "env" } });
  expect(error).toBeInstanceOf(errors.UnusableSiteKeyError);
  expect(error).toMatchObject({ name: "UnusableSiteKeyError", source: "env", reason });
  expect(error.message).toBe(`OTHER_SITE_KEY is not usable as a site key: ${detail}. ${refusal}${recovery}`);
  expect(error.message).not.toContain(raw);
});

it.each(["per-site-file", "legacy-shared-file", "volume-file", "legacy-volume-file"])(
  "keeps the legacy recovery warning for an empty %s", kind => {
    // The old file reader accepted any bytes; refusing a file must never imply it is safe to replace.
    const error = rejected({ raw: "", source: { kind, path: "/keys/site.hex" } });
    expect(error).toMatchObject({ source: "file", reason: "empty" });
    expect(error.message).toBe(`the site key file at /keys/site.hex is not usable as a site key: it is empty. ${refusal}${warning({ subject: "this file" })}`);
  },
);

it("keeps the same warning for malformed file material", () => {
  const error = rejected({ raw: "private-not-hex", source: { kind: "legacy-shared-file", path: "/keys/site.hex" } });
  expect(error).toMatchObject({ source: "file", reason: "not-hex" });
  expect(error.message).toBe(`the site key file at /keys/site.hex is not usable as a site key: ${notHex}. ${refusal}${warning({ subject: "this file" })}`);
});

it("translates the canonical keyring error with the injected host prefix", () => {
  const error = new UnusableRootKeyError({ source: "file", reason: "odd-length", message: "The keyring refuses to derive any key material from it." });
  expect(() => errors.rethrowKeyringError({ error })).toThrow("Another host refuses to derive any key material from it.");
  const impostor = Object.assign(new Error("unrelated failure"), { name: error.name });
  expect(() => errors.rethrowKeyringError({ error: impostor })).toThrow(impostor);
});

it("keeps exclusive-create diagnostics and configurations independent between hosts", () => {
  const other = createSiteKeyringCopy({ envVarName: "SECOND_KEY", refusalPrefix: "Second host refuses" });
  expect(other.envVarName).toBe("SECOND_KEY");
  expect(copy.envVarName).toBe("OTHER_SITE_KEY");
  expect(copy.siteRefusal).toBe("Another host refuses");
  expect(new errors.SiteKeyFileAlreadyExistsError({ keyFilePath: "/keys/site.hex" }).message)
    .toBe("a site key file already exists at /keys/site.hex — generate never overwrites an existing key");
});
