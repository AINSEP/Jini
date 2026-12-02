import { expect, it, vi } from "vitest";
import { UnusableRootKeyError, parseRootKeyHex, type RootKeyRejection } from "../../keyring.env.js";
import { createSiteKeyringCopy } from "../site-keyring-copy.js";
import { createSiteKeyringErrors } from "../site-keyring-errors.js";
import type { SiteKeySource } from "../material.js";

const copy = createSiteKeyringCopy({ envVarName: "OTHER_SITE_KEY", refusalPrefix: "Another host refuses", recoveryWarning: fixtureRecoveryWarning });
const errors = createSiteKeyringErrors({
  copy, UnusableSiteKeyError: UnusableRootKeyError,
  describeSource: source => `the site key file at ${source.path}`,
});
const refusal = "Another host refuses to derive any key material from it rather than sealing under a shortened or empty key.";
const notHex = 'it contains characters that are not hex digits (only 0-9 and a-f are allowed; a "0x" prefix, whitespace inside the value, or a base64 or PEM body all fail this)';

// These exact diagnostic cases came from the host's keyring boundary pins. Values are synthetic.
// This fixture explicitly opts into a permissive legacy-reader policy; Jini never assumes it.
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

function fixtureRecoveryWarning({ source, reason }: { source: SiteKeySource; reason: RootKeyRejection }, _optional = {}) {
  if (source.kind === "env" && reason !== "too-short") return "";
  return warning({ subject: source.kind === "env" ? "this value" : "this file" });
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
  const other = createSiteKeyringCopy({ envVarName: "SECOND_KEY", refusalPrefix: "Second host refuses", recoveryWarning: (_required, _optional = {}) => "" });
  expect(other.envVarName).toBe("SECOND_KEY");
  expect(copy.envVarName).toBe("OTHER_SITE_KEY");
  expect(copy.siteRefusal).toBe("Another host refuses");
  expect(new errors.SiteKeyFileAlreadyExistsError({ keyFilePath: "/keys/site.hex" }).message)
    .toBe("a site key file already exists at /keys/site.hex — generate never overwrites an existing key");
});

it.each(["env", "per-site-file", "legacy-shared-file", "volume-file", "legacy-volume-file"])(
  "does not claim a strict host previously sealed invalid %s material", kind => {
    const recoveryWarning = vi.fn((_required: { source: SiteKeySource; reason: RootKeyRejection }, _optional = {}) => "");
    const strictErrors = createSiteKeyringErrors({
      copy: createSiteKeyringCopy({ envVarName: "STRICT_KEY", refusalPrefix: "Strict host refuses", recoveryWarning }),
      UnusableSiteKeyError: UnusableRootKeyError, describeSource: source => `file at ${source.path}`,
    });
    const source = kind === "env" ? { kind } : { kind, path: "/keys/site.hex" };
    for (const raw of ["", "private-not-hex", "abc", "abcd"]) {
      const rejection = parseRootKeyHex({ raw });
      if (rejection.ok) throw new Error("Expected unusable fixture material");
      const error = strictErrors.unusableSiteKeyError({ source, rejection });
      expect(error).toBeInstanceOf(strictErrors.UnusableSiteKeyError);
      expect(error.reason).toBe(rejection.reason);
      expect(error.message).toMatch(/Strict host refuses.*empty key\.$/);
      expect(error.message).not.toContain("IMPORTANT");
      // The policy must never receive rejected bytes, even when it chooses no warning.
      expect(recoveryWarning).toHaveBeenLastCalledWith({ source, reason: rejection.reason });
    }
    expect(recoveryWarning).toHaveBeenCalledTimes(4);
  },
);

it("lets another host choose different warning conditions and wording without affecting existing hosts", () => {
  const otherCopy = createSiteKeyringCopy({
    envVarName: "CUSTOM_KEY", refusalPrefix: "Custom host refuses",
    recoveryWarning: ({ source, reason }, _optional = {}) =>
      source.kind === "env" && reason === "not-hex" ? " CUSTOM RECOVERY: consult the host archive." : "",
  });
  const otherErrors = createSiteKeyringErrors({
    copy: otherCopy, UnusableSiteKeyError: UnusableRootKeyError, describeSource: source => `file at ${source.path}`,
  });
  const rejection = { reason: "not-hex" as const, hexDigits: 15 };
  const envError = otherErrors.unusableSiteKeyError({ source: { kind: "env" }, rejection });
  expect(envError.message).toBe(`CUSTOM_KEY is not usable as a site key: ${notHex}. Custom host refuses to derive any key material from it rather than sealing under a shortened or empty key. CUSTOM RECOVERY: consult the host archive.`);
  for (const source of [{ kind: "env" }, { kind: "custom-file", path: "/keys/site.hex" }]) {
    const error = otherErrors.unusableSiteKeyError({ source, rejection: { reason: "too-short", hexDigits: 4 } });
    expect(error.message).not.toContain("RECOVERY");
  }
  expect(rejected({ raw: "abcd", source: { kind: "env" } }).message).toContain(warning({ subject: "this value" }));
});
