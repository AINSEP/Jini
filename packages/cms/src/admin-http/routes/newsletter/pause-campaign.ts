import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import type { NewsletterCampaign } from "../../http/newsletter.js";
import type { NewsletterCampaignTransitionFn } from "./campaigns.js";
import { admitNewsletterRequest, runNewsletterRoute, type NewsletterRouteBaseDeps, type NewsletterRoutePrincipal } from "./shared.js";

/** The deps this route reads: the base newsletter deps and the host's bound send-pipeline `pauseCampaign`. */
interface NewsletterPauseCampaignRouteDeps extends NewsletterRouteBaseDeps {
  pauseCampaign: NewsletterCampaignTransitionFn;
}

/** `PAUSE_CAMPAIGN` (api.spec.md §1) — `POST .../campaigns/:id/pause`, `sending` -> `paused`. `admin.newsletter.campaign.send`-gated. */
export const newsletterPauseCampaignRoute = defineJsonRoute<{ id: string }, { data: NewsletterCampaign }, NewsletterPauseCampaignRouteDeps, NewsletterRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/newsletter/campaigns/:id/pause",
  parse: (raw) => ok({ value: { id: String(raw.params.id) } }),
  handle: ({ input, deps, authorize }, { reporter } = {}) => runNewsletterRoute({ reporter, mapError: deps.mapNewsletterError, run: async () => {
    await admitNewsletterRequest({ authorize, deps, permission: "admin.newsletter.campaign.send", entityType: "newsletter_campaign" });
    const { campaign } = await deps.pauseCampaign({ workspaceId: deps.workspaceId, campaignId: input.id });
    return ok({ value: { data: campaign } });
  } }),
});
