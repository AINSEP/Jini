import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import {
  rejectSubscriptionNotFound,
  type NewsletterIssueConfirmationTokenFn,
  type NewsletterSubscriberContactReader,
  type NewsletterSubscriptionReader,
} from "./subscriptions.js";
import { admitNewsletterRequest, runNewsletterRoute, type NewsletterRouteBaseDeps, type NewsletterRoutePrincipal } from "./shared.js";

/** The deps this route reads: the base newsletter deps, the subscription lookup, the subscriber directory and the host's bound `issueConfirmationToken`. */
interface NewsletterResendConfirmationRouteDeps extends NewsletterRouteBaseDeps {
  newsletterSubscriptionRepo: NewsletterSubscriptionReader;
  newsletterSubscriberDirectory: NewsletterSubscriberContactReader;
  issueConfirmationToken: NewsletterIssueConfirmationTokenFn;
}

/** Why a resend sent nothing. */
type NewsletterResendFailureReason = "not_pending" | "no_contact" | "provider_refused";

/** `refusal` is the provider's own code, present when the host's `issueConfirmationToken` reports one. */
type NewsletterResendResult =
  | { delivered: true }
  | { delivered: false; reason: NewsletterResendFailureReason; refusal?: { errorCode: string; retryable: boolean } };

/** The route's answer for what the host's `issueConfirmationToken` reported. @complexity O(1). */
function resendResult({ issued }: { issued: unknown }, _optional: Record<string, never> = {}): NewsletterResendResult {
  const outcome = issued as { delivered?: boolean; refusal?: { errorCode: string; retryable: boolean } } | undefined;
  if (outcome?.delivered !== false) return { delivered: true };
  return { delivered: false, reason: "provider_refused", ...(outcome.refusal ? { refusal: outcome.refusal } : {}) };
}

/**
 * `RESEND_CONFIRMATION` (api.spec.md §1/§5) — `POST .../newsletter/subscriptions/:id/
 * resend-confirmation`. `admin.newsletter.subscriber.manage`-gated. `issueConfirmationToken`
 * already invalidates the subscription's prior unconsumed token before minting a new one ("newest
 * wins", behavior.spec.md §2.1) — exactly `RESEND_CONFIRMATION`'s contract.
 * `delivered` reports whether this call really sent a message. When `false`, `reason` says why: the
 * subscription is not pending, the subscriber directory has no contact for it (no token is issued),
 * or the mail provider refused the message. No anti-enumeration constant applies here: the caller already holds
 * `admin.newsletter.subscriber.manage` and names a subscription by its primary key, so an unknown id
 * is simply a 404. The public, email-keyed routes keep their own constant answers.
 */
export const newsletterResendConfirmationRoute = defineJsonRoute<{ id: string }, NewsletterResendResult, NewsletterResendConfirmationRouteDeps, NewsletterRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/newsletter/subscriptions/:id/resend-confirmation",
  parse: (raw) => ok({ value: { id: String(raw.params.id) } }),
  handle: ({ input, deps, authorize }, { reporter } = {}) => runNewsletterRoute({ reporter, mapError: deps.mapNewsletterError, run: async () => {
    await admitNewsletterRequest({ authorize, deps, permission: "admin.newsletter.subscriber.manage", entityType: "newsletter_subscription" });
    const subscription = await deps.newsletterSubscriptionRepo.findById({ workspaceId: deps.workspaceId, id: input.id });
    if (!subscription) rejectSubscriptionNotFound({ id: input.id });
    // Only a pending subscription is waiting for this mail; never re-ask a confirmed or unsubscribed one.
    if (subscription.status !== "pending") return ok({ value: { delivered: false, reason: "not_pending" } });
    const contact = await deps.newsletterSubscriberDirectory.getContact({ workspaceId: deps.workspaceId, subscriberId: subscription.subscriberId });
    if (!contact) return ok({ value: { delivered: false, reason: "no_contact" } });
    const issued = await deps.issueConfirmationToken({ workspaceId: deps.workspaceId, subscriptionId: subscription.id, recipientEmail: contact.email });
    return ok({ value: resendResult({ issued }) });
  } }),
});
