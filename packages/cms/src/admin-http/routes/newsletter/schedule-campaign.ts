import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

import type { NewsletterCampaign } from "../../http/newsletter.js";
import type { NewsletterCampaignResult } from "./campaigns.js";
import { admitNewsletterRequest, newsletterActorId, runNewsletterRoute, type NewsletterRouteBaseDeps, type NewsletterRoutePrincipal } from "./shared.js";

/** The host's `scheduleCampaign` (`draft` -> `scheduled`), deps already bound. */
type NewsletterScheduleCampaignFn = (
  required: { workspaceId: string; id: string; actorId: string; scheduledAt: string },
  optional?: Record<string, never>,
) => Promise<NewsletterCampaignResult>;

/** The deps this route reads: the base newsletter deps, the clock for "now" and the host's bound `scheduleCampaign`. */
interface NewsletterScheduleCampaignRouteDeps extends NewsletterRouteBaseDeps {
  clock: { nowIso(): string };
  scheduleCampaign: NewsletterScheduleCampaignFn;
}

/**
 * `SCHEDULE_CAMPAIGN` (api.spec.md §1/§4) — `POST .../campaigns/:id/schedule`, `draft` ->
 * `scheduled`. `scheduledAt` is optional (absent/null = send as soon as the pipeline picks it up);
 * `scheduleCampaign` (`campaign-write-service.ts`) requires a `string`, so an absent/null value
 * defaults to "now" here at the route layer (a reasonable, disclosed route-level interpretation of
 * "as soon as the pipeline picks it up" — the write chokepoint's own type does not model a null
 * `scheduledAt`, and changing that type is out of this dispatch's scope).
 */
export const newsletterScheduleCampaignRoute = defineJsonRoute<{ id: string; scheduledAt: string | undefined }, { data: NewsletterCampaign }, NewsletterScheduleCampaignRouteDeps, NewsletterRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/newsletter/campaigns/:id/schedule",
  parse: (raw) => {
    const scheduledAt = (raw.body as { scheduledAt?: unknown } | undefined)?.scheduledAt;
    if (scheduledAt != null && typeof scheduledAt !== "string") {
      rejectRoute({ status: 400, error: "scheduledAt must be a date-time string when provided", code: "NEWSLETTER_VALIDATION_ERROR" });
    }
    return ok({ value: { id: String(raw.params.id), scheduledAt: scheduledAt ?? undefined } });
  },
  handle: ({ input, deps, context, authorize }, { reporter } = {}) => runNewsletterRoute({ reporter, mapError: deps.mapNewsletterError, run: async () => {
    await admitNewsletterRequest({ authorize, deps, permission: "admin.newsletter.campaign.schedule", entityType: "newsletter_campaign" });
    // Absent/null resolves to "now" — see the route doc for why.
    const scheduledAt = input.scheduledAt ?? deps.clock.nowIso();
    const { campaign } = await deps.scheduleCampaign({ workspaceId: deps.workspaceId, id: input.id, actorId: newsletterActorId({ context }), scheduledAt });
    return ok({ value: { data: campaign } });
  } }),
});
