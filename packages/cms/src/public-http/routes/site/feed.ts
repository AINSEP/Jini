import { buildFeed, FEED_PATH, renderRssXml } from "../../../seo/feed.js";
import { textDocument, withServingOrigin, type PublicSeoRawRoute, type SeoDocumentRouteDeps } from "./seo-route-shared.js";

/** What the host injects. The channel title is the host's site title (its own settings and fallbacks). */
export type FeedRouteDeps = SeoDocumentRouteDeps;

/**
 * `GET /feed.xml` — the public RSS 2.0 feed; public and unauthenticated, links on the serving origin.
 * @complexity One feed build (post list) plus O(n) serialization.
 */
export const feedRoute: PublicSeoRawRoute<FeedRouteDeps> = {
  method: "get",
  path: FEED_PATH,
  requestFacts: true,
  handle: async ({ raw, deps }) => {
    await deps.seoReady;
    const seoDeps = withServingOrigin({ raw, seoDeps: deps.seoDeps });
    const siteTitle = await deps.resolveSiteTitle({ workspaceId: deps.workspaceId });
    const feed = await buildFeed({ deps: seoDeps, input: { workspaceId: deps.workspaceId, siteTitle } }, {});
    return textDocument({ body: renderRssXml({ feed }, {}), contentType: "application/rss+xml", cacheControl: deps.cacheControl });
  },
};
