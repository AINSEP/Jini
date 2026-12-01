/**
 * @file Who may read what about an incident. The rule, stated once: redaction removes known secret
 * shapes; it does not decide who may read a fact. No error text is shown to a caller because it was
 * redacted. Callers receive fixed words; an authorised caller may also read the listed class/code label.
 *
 * | Audience | Gets |
 * |---|---|
 * | `anonymous` | the fallback words and the error ID. No details block |
 * | `signed-in` | Copy details: ID, step, versions, time, and a fixed cause sentence |
 * | `authorized` | the same, plus the listed class/code label |
 */
import type { SecretRedactionOptions } from '../redaction-patterns.js';
import { formatUserFacingError, type UserFacingError } from '../user-facing-error.js';

/**
 * `anonymous`: nobody is signed in. `signed-in`: an authenticated principal. `authorized`: the
 * boundary's permission check for THIS operation has also passed.
 */
export type ErrorAudience = 'anonymous' | 'signed-in' | 'authorized';

/** The cause every signed-in caller sees. It names where the facts are without stating any. */
export const INCIDENT_CAUSE_SENTENCE = 'The error ID identifies the server report.';

/** Options of {@link discloseIncident}. */
export interface DiscloseIncidentOptions {
  readonly time?: string;
  readonly redaction?: SecretRedactionOptions;
}

function disclosedCause(required: { audience: ErrorAudience; label: string }): string {
  if (required.audience !== 'authorized') return INCIDENT_CAUSE_SENTENCE;
  return `${INCIDENT_CAUSE_SENTENCE} Failure class: ${required.label}.`;
}

/**
 * The Copy-details block an incident's caller may read, or `undefined` for an anonymous caller.
 * `label` is a class label and listed code (`Error(SQLITE_BUSY)`), both approved by listing.
 * @complexity O(length of the fixed detail text) for redaction.
 */
export function discloseIncident(
  required: {
    audience: ErrorAudience; step: string; label: string; errorId: string;
    fallback: { readonly message: string; readonly action: string };
    versions: { readonly app: string; readonly jini: string };
  },
  optional: DiscloseIncidentOptions = {},
): UserFacingError | undefined {
  if (required.audience !== 'signed-in' && required.audience !== 'authorized') return undefined;
  return formatUserFacingError(
    { message: required.fallback.message, action: required.fallback.action, step: required.step, cause: disclosedCause(required) },
    {
      ...optional.redaction, errorId: required.errorId, appVersion: required.versions.app, jiniVersion: required.versions.jini,
      ...(optional.time === undefined ? {} : { time: optional.time }),
    },
  );
}
