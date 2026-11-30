import { expect, it } from "vitest";
import type { SeoPostRecord } from "../../ports.js";
import type { GetEntryMetaDeps } from "../../seo.js";
import type { PageHeadContext } from "../../types.js";
import { createSeoPageHeadHook } from "../page-head-contributor.js";

const IMAGE = "https://cdn.example/body-cover.png";
const DEFAULT = "https://cdn.example/site-default.png";
const TWITTER = "https://cdn.example/twitter.png";
const NOW = "2026-11-29T00:00:00.000Z";

function fixture({ overrides, defaultImage }: { overrides: Record<string, string | undefined>; defaultImage?: string }) {
  const post: SeoPostRecord = { id: "post-a", workspaceId: "site", title: "Post", slug: "post", kind: "post", status: "published",
    bodyFormat: "html", bodyHtml: `<img src="${IMAGE}" alt="Cover">`, bodyJson: null,
    seoExtJson: JSON.stringify(overrides), updatedAt: NOW, version: 1 };
  const deps: GetEntryMetaDeps = {
    postRepo: { findById: async () => post, extractPlainText: () => "", isTrashed: () => false },
    settings: { getSeoSettings: async () => ({ titleTemplate: "%s", defaultRobots: { noindex: false, nofollow: false },
      sitemapEnabled: true, robotsRules: [], ...(defaultImage ? { defaultOgImage: defaultImage } : {}) }),
      isDefaultRobotsNoindexExplicitlySet: async () => false },
    media: {
      featuredImage: { findMediaByIdOrSlug: async () => null, resolveFeaturedImageRef: async () => ({ ok: true }),
        mediaUrlKey: () => { throw new Error("Unexpected library image lookup"); },
        mediaPublicPath: () => { throw new Error("Unexpected library image path"); } },
      transformDefinitionRepo: { listByName: async () => [] },
    },
    originRegistry: { canonicalOrigin: async () => ({ scheme: "https", host: "site.example", verifiedAt: NOW, source: "workspace-setting" }),
      isAllowedRedirectTarget: async () => false, isAllowedEgressTarget: async () => false },
    runtimeMode: "production", urls: { postPublicPath: ({ slug }) => `/${slug}`, urlFor: async () => null },
    liveness: { isScheduledAt: () => false, isLiveAt: () => true, postDisplayDateIso: () => NOW }, clock: { nowIso: () => NOW },
  };
  const ctx: PageHeadContext = { workspaceId: "site", route: "/post", canonicalUrl: "/post", siteTitle: "Site",
    entry: { id: post.id, type: "post", slug: "post", title: "Post", status: "published", updatedAt: NOW, ext: {} } };
  return { deps, post, ctx };
}

it.each([
  { name: "no Twitter fallback", overrides: {}, expectedTwitter: undefined, expectedSchema: undefined },
  { name: "the site default for Twitter", overrides: {}, defaultImage: DEFAULT, expectedTwitter: DEFAULT, expectedSchema: undefined },
  { name: "an authored Twitter override", overrides: { twitterImage: TWITTER }, expectedTwitter: TWITTER, expectedSchema: undefined },
  { name: "an authored OG image equal to the body cover", overrides: { ogImage: IMAGE }, expectedTwitter: IMAGE, expectedSchema: IMAGE },
])("keeps an external body cover OG-only with $name", async ({ overrides, defaultImage, expectedTwitter, expectedSchema }) => {
  const f = fixture({ overrides, ...(defaultImage ? { defaultImage } : {}) });
  const stored = JSON.stringify(f.post);
  const head = await createSeoPageHeadHook({ deps: f.deps, rootSlug: "home", siteTitle: async () => undefined }).handle(f.ctx);
  expect(head.find(element => element.kind === "og" && element.property === "og:image"))
    .toEqual({ kind: "og", property: "og:image", content: IMAGE, priority: 143 });
  const twitter = head.find(element => element.kind === "meta" && element.name === "twitter:image");
  expect(twitter).toEqual(expectedTwitter === undefined ? undefined : { kind: "meta", name: "twitter:image", content: expectedTwitter, priority: 153 });
  const article = head.find(element => element.kind === "jsonld" && element.data["@type"] === "Article");
  expect(article).toEqual({ kind: "jsonld", priority: 900, data: { "@context": "https://schema.org", "@type": "Article", headline: "Post",
    ...(expectedSchema === undefined ? {} : { image: expectedSchema }) } });
  expect(JSON.stringify(f.post)).toBe(stored);
});
