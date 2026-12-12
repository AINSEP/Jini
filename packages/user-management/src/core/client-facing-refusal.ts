/**
 * @file The flat `{ error, code?, details? }` refusal body this package's routes answer, built only
 * from a `ClientFacingError`. The route constructs that carrier itself at the typed-error check,
 * naming the exact code and message it chooses to disclose; this module never sees the caught value.
 */
import type { ClientFacingError } from "@jini-ai/core/contracts/server";

/** The wire shape every refusal here keeps: `code` and `details` present only when the route sends them. */
export interface ClientFacingRefusalBody { error: string; code?: string; details?: unknown }

/**
 * Answer a classified refusal with the carrier's own text and code.
 * @param optional.details Structured facts the route already sends beside the message.
 * @param optional.includeCode `false` for the few answers whose wire body has never carried a code.
 * @complexity O(1).
 */
export function clientFacingRefusalBody(
  { refusal }: { refusal: ClientFacingError },
  { details, includeCode = true }: { details?: unknown; includeCode?: boolean } = {},
): ClientFacingRefusalBody {
  const body: ClientFacingRefusalBody = { error: refusal.message };
  if (includeCode) body.code = refusal.apiError.code;
  if (details !== undefined) body.details = details;
  return body;
}
