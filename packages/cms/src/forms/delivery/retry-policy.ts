import type { OutboxRetryPolicy } from "@jini-ai/core/contracts/site/events-outbox";
/**
 * @file Retry policy for delivery jobs, in the shape the outbox worker's per-event resolver
 * accepts. The backoff curve is injected: the host chooses it (typically its outgoing-webhook
 * schedule, which is longer than the in-process default), and this package stays independent of
 * whichever package owns that curve.
 */
import { FORM_DELIVERY_LEDGER_CODES } from "@jini-ai/core/contracts/site/cms-forms";
import { FormDeliveryError } from "./errors.js";

/** Forms always supplies the outbox's retry predicate and safe failure-code allowlist. */
export type FormDeliveryRetryPolicy = Required<OutboxRetryPolicy>;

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
