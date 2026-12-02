import type { RootKeyRejection } from "../keyring.env.js";
import type { createSiteKeyringErrors } from "./site-keyring-errors.js";

const SITE_KEY_LENGTH_BYTES = 32;

/**
 * @file Site-key diagnostics and the inherited keyring security rationale
 * (ADR-PIPE-015 Phase 1, GAP-02/GAP-03).
 *
 * Purpose:
 * The real site-key source `signing.keyring.ts`'s signer depends on. Never persists the derived
 * signing secret itself (ADR-024 secret invariant, ADR-036 §5) — only the *root* key material is
 * held, and every signing secret is re-derived via HKDF on demand from it.
 *
 * ## Site key sources and durability
 *
 * This is the one site key the Security page manages. The source-policy module owns how
 * the host's configured environment source is read, so reader defaults can never disagree with the boot gate or UI.
 * Ordered sources are required and read-only; `ensureSiteKey` owns unattended local creation.
 * A credential reader must never silently mint a key for a paid third-party credential, and an
 * anonymous newsletter request must never choose the key the credential store adopts.
 *
 * Hosts keep local keys outside portable site folders (ADR-012) and production keys on a durable
 * volume, rather than ephemeral home storage (the 2026-09-09 durability bug, ddfa5e07). Hosts
 * choose whether each consumer may read files; backups containing both credentials and their
 * unlocking key have an explicit security tradeoff. Product paths and source lists stay injected.
 *
 * Architectural role:
 * The existing ordered-keyring adapter implements `KeyringPort`. `EnvOrFileKeyring` has no webhook policy —
 * `deriveSigningSecret` is the one webhook-specific method the port still carries (see
 * the core vault contract); `derive` is the generic seam other consumers use.
 *
 * Contract rationale for the Jini implementation and this host boundary:
 *
 * Resolve the configured sources on every derivation, so recovery takes effect without a restart. Throws — never
 * returns a placeholder — if neither source is available, or if the source that IS present does
 * not pass {@link parseSiteKeyHex}.
 *
 * Both branches validate through that ONE parser, the same one {@link inspectSiteKeyMaterial}
 * uses, so the Secrets screen and this sealer cannot disagree about whether a key is usable.
 * Before 2026-09-16 only the env branch validated: the file branch was a bare
 * `Buffer.from(hex, "hex")`, which turns non-hex content into a zero-length buffer that
 * `hkdfSync` accepts — every credential was then sealed under a key computable from this
 * module's public constants, while the status screen said the key was unusable.
 *
 * @throws {UnusableSiteKeyError} The env var or key file is present but malformed or too short.
 *
 * The required ordered-source resolver (site-key
 * plan §A.1 slice 1). Tries each source in order; the first one whose material is PRESENT wins —
 * present-but-invalid still wins (and throws), it does not fall through to the next source, for
 * the same reason the hardcoded path never silently skips a malformed env var: silently trying
 * the next source could seal data under a DIFFERENT key than the operator thinks is active.
 *
 * Never auto-generates: minting a site key is `ensureSiteKey`'s job; all readers stay read-only.
 *
 * @throws {UnusableSiteKeyError} The first present source's material fails {@link parseSiteKeyHex}.
 * @throws {Error} No source in the list has any material at all.
 * @complexity O(n) in `sources.length`, each step at most one file read.
 *
 * The env source. Only a too-short value can have been accepted
 *  before 2026-09-16 (malformed hex always threw here), so only that case carries the
 *  already-sealed warning.
 *
 * The file source. Every rejection here carries the already-sealed
 *  warning: before 2026-09-16 this branch accepted ANY file content, so an install may have been
 *  sealing under it. Never rewrites, deletes or "repairs" the file — recovery is a separate,
 *  owner-level decision this module does not make.
 *
 * HKDF(siteKey, info = `${workspaceId}:${subscriptionId}:v${version}`) — shared by every keyring
 *  here so a key checked in memory derives exactly what the installed one will.
 *
 * `purpose` is bound into the info string (not just a label) so it is a real domain-separation
 *  boundary from {@link deriveSigningSecretFromSiteKey} (ports.ts KeyringPort doc).
 *
 * A {@link KeyringPort} over one given site key, held only in memory — for checking a candidate
 * (a pasted site key, or the key "Start fresh" keeps) against sealed rows BEFORE it is written
 * anywhere. Derives exactly as {@link EnvOrFileKeyring} does.
 *
 * @throws {Error} `hex` is not a valid site key ({@link parseSiteKeyHex}) — callers validate first.
 */

const SITE_KEY_REJECTION_DETAIL: Record<RootKeyRejection, (required: { hexDigits: number }, optional?: Record<string, never>) => string> = {
  empty: (_required, _optional = {}) => "it is empty",
  "not-hex": (_required, _optional = {}) =>
    'it contains characters that are not hex digits (only 0-9 and a-f are allowed; a "0x" prefix, whitespace inside the value, or a base64 or PEM body all fail this)',
  "odd-length": ({ hexDigits }, _optional = {}) =>
    `it has an odd number of hex digits (${hexDigits}), so it does not describe whole bytes — usually a partial write or a truncated copy`,
  "too-short": ({ hexDigits }, _optional = {}) =>
    `it is ${hexDigits / 2} bytes (${hexDigits} hex digits); a site key must be at least ${SITE_KEY_LENGTH_BYTES} bytes (${SITE_KEY_LENGTH_BYTES * 2} hex digits) — usually a truncated copy`,
};

/** Format site-key diagnostics without receiving or disclosing key material. The host supplies
 * its environment name and refusal prefix; validation and legacy recovery advice stay shared. */
export function createSiteKeyringCopy(required: {
  envVarName: string;
  refusalPrefix: string;
}, _optional: Record<string, never> = {}): Parameters<typeof createSiteKeyringErrors>[0]["copy"] {
  return {
    envVarName: required.envVarName,
    fileWarningSubject: "this file",
    envWarningSubject: "this value",
    rejectionDetail: SITE_KEY_REJECTION_DETAIL,
    refusal: ({ subject, detail }, _optional = {}) => `${subject} is not usable as a site key: ${detail}. ${required.refusalPrefix} to derive any key material from it rather than sealing under a shortened or empty key.`,
    sealedWarning: ({ subject }, _optional = {}) => ` IMPORTANT: anything this site sealed while ${subject} was in place was sealed under key material derived from these same bytes, ` +
      `not from a real ${SITE_KEY_LENGTH_BYTES}-byte key, so those stored credentials are not protected as intended — with empty or very short material the derived key is computable from published constants. ` +
      `Replacing or regenerating the key will NOT restore them; it will make them unreadable. ` +
      `Do not overwrite, delete or regenerate this key until you have decided what to do with the credentials already stored.`,
    alreadyExists: ({ keyFilePath }, _optional = {}) => `a site key file already exists at ${keyFilePath} — generate never overwrites an existing key`,
    rootRefusal: "The keyring refuses",
    siteRefusal: required.refusalPrefix,
  };
}
