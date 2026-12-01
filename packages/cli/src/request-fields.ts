/**
 * Strict field validation for a host command that reads one JSON request on stdin.
 * `invalid` is always injected by the host, so wire codes and wording stay the host's;
 * this module mints no error class.
 */

/** The host's refusal factory; its error is thrown for every rejected input. */
export interface InvalidRequestPort {
  invalid: () => Error;
}

/**
 * Parse bounded JSON without allowing parser diagnostics (which can quote secrets) to escape.
 * @throws the host's `invalid()` error for null or over-cap text, bad JSON, arrays and non-objects.
 * @complexity O(n) time and space for n bytes of JSON.
 */
export function parseRequestObject(
  { text }: { text: string | null },
  { maxBytes, invalid }: InvalidRequestPort & { maxBytes?: number },
): Record<string, unknown> {
  if (text === null || (maxBytes !== undefined && Buffer.byteLength(text) > maxBytes)) throw invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw invalid(); }
  return requireObject({ value: parsed }, { invalid });
}

export function requireObject({ value }: { value: unknown }, { invalid }: InvalidRequestPort): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
