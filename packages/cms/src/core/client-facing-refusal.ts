/**
 * @file The flat `{ error, code?, details? }` refusal body cms routes answer for a typed, caller-safe
 * refusal, built only from a `ClientFacingError`. The route constructs that carrier itself at the
 * typed-error check, naming the exact code and message it chooses to disclose; nothing here ever
 * sees the caught value, so no other error's text can reach a response through this module.
 */
import type { ClientFacingError } from "@jini-ai/core/contracts/server";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";

/** The wire shape every refusal here keeps: `code` and `details` present only when the route sends them. */
export interface ClientFacingRefusalBody { error: string; code?: string; details?: unknown }

/** Options of {@link clientFacingRefusalBody} and {@link rejectClientFacing}. */
export interface ClientFacingRefusalOptions {
  /** Structured facts the route already sends beside the message. */
  readonly details?: unknown;
  /** `false` for the few answers whose wire body has never carried a code. */
  readonly includeCode?: boolean;
}

/**
 * Answer a classified refusal with the carrier's own text and code.
 * @complexity O(1).
 */
export function clientFacingRefusalBody(
  { refusal }: { refusal: ClientFacingError },
  { details, includeCode = true }: ClientFacingRefusalOptions = {},
): ClientFacingRefusalBody {
  const body: ClientFacingRefusalBody = { error: refusal.message };
  if (includeCode) body.code = refusal.apiError.code;
  if (details !== undefined) body.details = details;
  return body;
}

/**
 * Throw the classified refusal as the host's flat JSON envelope at `status`.
 * @returns Never; the injected adapter error port writes the response.
 * @complexity O(1).
 */
export function rejectClientFacing(
  { status, refusal }: { status: number; refusal: ClientFacingError },
  optional: ClientFacingRefusalOptions = {},
): never {
  throw new RouteRefusalError({ status, body: clientFacingRefusalBody({ refusal }, optional) });
}
