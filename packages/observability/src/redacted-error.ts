import { redactSecrets, type SecretRedactionPattern } from "@jini-ai/core/redaction";

export interface ErrorRedactionOptions {
  exactSecrets?: readonly string[] | undefined;
  extraPatterns?: readonly SecretRedactionPattern[] | undefined;
}
const redact = (text: string, { exactSecrets, extraPatterns }: ErrorRedactionOptions): string =>
  redactSecrets({ input: text }, { ...(exactSecrets ? { exactSecrets } : {}), ...(extraPatterns ? { extraPatterns } : {}) });

/**
 * A copy of `error` with its message and stack redacted, or the original when nothing needed
 * redacting (so identity survives for callers that compare). Non-Error throws become an Error.
 * `exactSecrets` (e.g. the credential a failing call used) are blanked even without a known shape;
 * `extraPatterns` are host-owned credential shapes (a product's own key format) Jini cannot know.
 * The helper preserves identity and leaves causes and custom fields as-is on the original.
 * Use `safeErrorSummary` for a bounded projection of an arbitrary thrown value.
 * @complexity O(n) in message + stack length.
 */
export function redactedError({ error }: { error: unknown }, options: ErrorRedactionOptions = {}): Error {
  if (!(error instanceof Error)) return new Error(redact(typeof error === "string" ? error : `non-Error thrown: ${typeof error}`, options));
  const message = redact(error.message, options);
  const stack = error.stack === undefined ? undefined : redact(error.stack, options);
  if (message === error.message && stack === error.stack) return error;
  const copy = new Error(message);
  copy.name = error.name;
  if (stack === undefined) delete copy.stack;
  else copy.stack = stack;
  return copy;
}
