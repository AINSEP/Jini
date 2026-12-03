import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import type { NewsletterCampaign } from "../../http/newsletter.js";
import { rejectCampaignNotFound, type NewsletterCampaignReader } from "./campaigns.js";
import { admitNewsletterRequest, runNewsletterRoute, type NewsletterRouteBaseDeps, type NewsletterRoutePrincipal } from "./shared.js";

/** The deps this route reads: the base newsletter deps and the one campaign lookup. */
interface NewsletterGetCampaignRouteDeps extends NewsletterRouteBaseDeps {
  newsletterCampaignRepo: NewsletterCampaignReader;
}

/** `GET_CAMPAIGN` (api.spec.md §1) — fetch a single campaign. `admin.newsletter.read`-gated. */
export const newsletterGetCampaignRoute = defineJsonRoute<{ id: string }, { data: NewsletterCampaign }, NewsletterGetCampaignRouteDeps, NewsletterRoutePrincipal>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/newsletter/campaigns/:id",
  parse: (raw) => ok({ value: { id: String(raw.params.id) } }),
  handle: ({ input, deps, authorize }, { reporter } = {}) => runNewsletterRoute({ reporter, mapError: deps.mapNewsletterError, run: async () => {
    await admitNewsletterRequest({ authorize, deps, permission: "admin.newsletter.read", entityType: "newsletter_campaign" });
    const campaign = await deps.newsletterCampaignRepo.findById({ workspaceId: deps.workspaceId, id: input.id });
    if (!campaign) rejectCampaignNotFound({ id: input.id });
    return ok({ value: { data: campaign } });
  } }),
});
