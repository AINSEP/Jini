import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

import type { NewsletterSubscription } from "../../http/newsletter.js";
import { NEWSLETTER_SUBSCRIPTION_SOURCES, type NewsletterSaveSubscriptionFn, type NewsletterSubscriptionSource } from "./subscriptions.js";
import { admitNewsletterRequest, runNewsletterRoute, type NewsletterRouteBaseDeps, type NewsletterRoutePrincipal } from "./shared.js";

/** The deps this route reads: the base newsletter deps and the host's bound `saveSubscription`. */
interface NewsletterCreateSubscriptionRouteDeps extends NewsletterRouteBaseDeps {
  saveSubscription: NewsletterSaveSubscriptionFn;
}

/**
 * `CREATE_SUBSCRIPTION` (api.spec.md §1/§4) — `POST .../newsletter/lists/:listId/subscriptions`.
 * `admin.newsletter.subscriber.manage`-gated. `subscriberId` must resolve to an existing Members
 * principal (REQ-10; `saveSubscription` checks that, not this route); `source` defaults to `admin`.
 * Both body fields are checked in `parse`, subscriber first, so a bad body is a 400 before the
 * permission check, as the hand-written route answered it. A non-string `source` is not an error: it
 * falls back to the default, exactly as before.
 */
export const newsletterCreateSubscriptionRoute = defineJsonRoute<{ listId: string; subscriberId: string; source: NewsletterSubscriptionSource }, { data: NewsletterSubscription; delivered?: false; refusal?: { errorCode: string; retryable: boolean } }, NewsletterCreateSubscriptionRouteDeps, NewsletterRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/newsletter/lists/:listId/subscriptions",
  parse: (raw) => {
    const body = (raw.body ?? {}) as { subscriberId?: unknown; source?: unknown };
    const { subscriberId } = body;
    if (typeof subscriberId !== "string") rejectRoute({ status: 400, error: "subscriberId is a required string", code: "VALIDATION_ERROR" });
    const requestedSource = typeof body.source === "string" ? body.source : "admin";
    const source = NEWSLETTER_SUBSCRIPTION_SOURCES.find((value) => value === requestedSource);
    if (source === undefined) rejectRoute({ status: 400, error: "source must be one of admin, import, api", code: "VALIDATION_ERROR" });
    return ok({ value: { listId: String(raw.params.listId), subscriberId, source } });
  },
  handle: ({ input, deps, authorize }, { reporter } = {}) => runNewsletterRoute({ reporter, mapError: deps.mapNewsletterError, run: async () => {
    await admitNewsletterRequest({ authorize, deps, permission: "admin.newsletter.subscriber.manage", entityType: "newsletter_subscription" });
    const { subscription, delivered, refusal } = await deps.saveSubscription({ workspaceId: deps.workspaceId, listId: input.listId, subscriberId: input.subscriberId, source: input.source });
    return ok({ value: { data: subscription, ...(delivered === false ? { delivered, ...(refusal ? { refusal } : {}) } : {}) } });
  } }),
}, { successStatus: 201 });
