import assert from "node:assert/strict";
import { test } from "vitest";
import type { SeoPostRecord } from "../../ports.js";
import type { GetEntryMetaDeps } from "../../seo.js";
import type { PageHeadContext } from "../../types.js";
import { createSeoPageHeadHook } from "../page-head-contributor.js";

test("BUG J-B39: an authored SEO image still reaches JSON-LD when it matches the body cover", async () => {
  const image = "https://cdn.example/cover.png";
  const now = "2026-11-25T00:00:00.000Z";
  const post: SeoPostRecord = { id: "post-a", workspaceId: "site", title: "Post", slug: "post", kind: "post", status: "published",
    bodyFormat: "html", bodyHtml: `<img src="${image}" alt="Cover">`, bodyJson: null,
    seoExtJson: JSON.stringify({ ogImage: image }), updatedAt: now, version: 1 };
  const deps: GetEntryMetaDeps = {
    postRepo: { findById: async ({ id }) => id === "post-a" ? post : null, extractPlainText: () => "", isTrashed: () => false },
    settings: { getSeoSettings: async () => ({ titleTemplate: "%s", defaultRobots: { noindex: false, nofollow: false }, sitemapEnabled: true, robotsRules: [] }),
      isDefaultRobotsNoindexExplicitlySet: async () => false },
    media: {
      featuredImage: { findMediaByIdOrSlug: async () => null, resolveFeaturedImageRef: async () => ({ ok: true }),
        mediaUrlKey: () => { throw new Error("unexpected media key"); }, mediaPublicPath: () => { throw new Error("unexpected media path"); } },
      transformDefinitionRepo: { listByName: async () => [] },
    },
    originRegistry: { canonicalOrigin: async () => ({ scheme: "https", host: "site.example", verifiedAt: now, source: "workspace-setting" }),
      isAllowedRedirectTarget: async () => false, isAllowedEgressTarget: async () => false },
    runtimeMode: "production",
    urls: { postPublicPath: ({ slug }) => `/${slug}`, urlFor: async () => null },
    liveness: { isScheduledAt: () => false, isLiveAt: () => true, postDisplayDateIso: () => now },
    clock: { nowIso: () => now },
  };
  const ctx: PageHeadContext = { workspaceId: "site", route: "/post", canonicalUrl: "/post", siteTitle: "Site",
    entry: { id: "post-a", type: "post", slug: "post", title: "Post", status: "published", updatedAt: now, ext: {} } };

  const head = await createSeoPageHeadHook({ deps, rootSlug: "home", siteTitle: async () => undefined }).handle(ctx);

  assert.deepEqual(head.find(element => element.kind === "og" && element.property === "og:image"),
    { kind: "og", property: "og:image", content: image, priority: 143 });
  assert.deepEqual(head.find(element => element.kind === "jsonld" && element.data["@type"] === "Article"),
    { kind: "jsonld", priority: 900, data: { "@context": "https://schema.org", "@type": "Article", headline: "Post", image } });
});
