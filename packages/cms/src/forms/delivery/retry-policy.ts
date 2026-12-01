/**
 * @file Retry policy for delivery jobs, in the shape the outbox worker's per-event resolver
 * accepts. The backoff curve is injected: the host chooses it (typically its outgoing-webhook
 * schedule, which is longer than the in-process default), and this package stays independent of
 * whichever package owns that curve.
 */
import { FORM_DELIVERY_LEDGER_CODES } from "@jini-ai/core/contracts/site/cms-forms";
import { FormDeliveryError } from "./errors.js";

/** Structurally compatible with the outbox `OutboxRetryPolicy`, declared locally so forms does
 * not depend on the infra package. */
export interface FormDeliveryRetryPolicy {
  readonly maxAttempts: number;
  backoffMs(required: { attempts: number; random: () => number; error: unknown }): number;
  retryable(required: { error: unknown }): boolean;
  /** The closed list the outbox worker may store in `lastError`, and the code of one failure.
   * The worker stores `codeOf(...)` only when it is in `codes`; any other failure (a worker
   * timeout, a storage error) stores its class label, which the status view reads as `delivery-failed`. */
  readonly failureCodes: { readonly codes: readonly string[]; codeOf(required: { error: unknown }): string | undefined };
}

/**
 * Builds the delivery retry policy: an explicit non-retryable {@link FormDeliveryError} goes
 * terminal at once; an adapter's `retryAfterMs` (already capped at
 * `FORM_DELIVERY_MAX_RETRY_AFTER_MS` by the error itself) can lengthen the wait but never shorten
 * the host backoff. Any other error, such as a worker timeout, retries on the host backoff.
 * @example formDeliveryRetryPolicy({ backoffMs: ({ attempts, random }) => backoff({ attempts }, { random }), maxAttempts: 8 })
 */
export function formDeliveryRetryPolicy(
  required: { backoffMs: (required: { attempts: number; random: () => number }) => number; maxAttempts: number },
  _optional: Record<string, never> = {},
): FormDeliveryRetryPolicy {
  return {
    maxAttempts: required.maxAttempts,
    retryable: ({ error }) => !(error instanceof FormDeliveryError) || error.retryable,
    failureCodes: {
      codes: FORM_DELIVERY_LEDGER_CODES,
      // By class, never by a `code` property alone: any thrown value can carry one.
      codeOf: ({ error }) => (error instanceof FormDeliveryError ? error.code : undefined),
    },
    backoffMs: ({ attempts, random, error }) => {
      const backoff = required.backoffMs({ attempts, random });
      const retryAfterMs = error instanceof FormDeliveryError ? error.retryAfterMs : undefined;
      return retryAfterMs === undefined ? backoff : Math.max(backoff, retryAfterMs);
    },
  };
}
