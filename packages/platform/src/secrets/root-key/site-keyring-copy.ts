import type { RootKeyRejection } from "../keyring.env.js";
import type { createSiteKeyringErrors } from "./site-keyring-errors.js";

const SITE_KEY_LENGTH_BYTES = 32;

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
 * its environment name, refusal prefix and recovery policy; no legacy reader is assumed. */
export function createSiteKeyringCopy(required: {
  envVarName: string;
  refusalPrefix: string;
  recoveryWarning: Parameters<typeof createSiteKeyringErrors>[0]["copy"]["recoveryWarning"];
}, _optional: Record<string, never> = {}): Parameters<typeof createSiteKeyringErrors>[0]["copy"] {
  return {
    envVarName: required.envVarName,
    rejectionDetail: SITE_KEY_REJECTION_DETAIL,
    refusal: ({ subject, detail }, _optional = {}) => `${subject} is not usable as a site key: ${detail}. ${required.refusalPrefix} to derive any key material from it rather than sealing under a shortened or empty key.`,
    recoveryWarning: required.recoveryWarning,
    alreadyExists: ({ keyFilePath }, _optional = {}) => `a site key file already exists at ${keyFilePath} — generate never overwrites an existing key`,
    rootRefusal: "The keyring refuses",
    siteRefusal: required.refusalPrefix,
  };
}
