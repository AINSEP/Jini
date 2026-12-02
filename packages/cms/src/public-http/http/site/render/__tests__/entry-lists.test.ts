import { expect, it, vi } from "vitest";
import { entryList, productEntryContent, productEntryList } from "../components/entry-lists.js";
import type { SiteRenderContext } from "../../render-context.js";
import type { PublicPostRecord as PostRecord } from "../../../../../posts/post.js";

it("keeps the next link on the second non-final batch", () => {
  const posts: PostRecord[] = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, workspaceId: "ws", title: `T<${i}>`, slug: `s${i}`, kind: "post", bodyFormat: "doc", bodyHtml: null, bodyJson: {}, status: "published", updatedAt: "2026-01-01T00:00:00Z", version: 1 }));
  const ctx: SiteRenderContext = {
    siteTitle: "Site", route: "home", posts, products: [], themeName: null, widgetRegions: {}, widgetInlineResolved: new Map(),
    mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(), assignedTerms: [], listing: { pagePath: "/blog", after: 12 },
  };
  const { listing: _listing, ...withoutListing } = ctx;
  const renderCoverImageTag = vi.fn(() => "<img>");
  const html = entryList({ ctx, props: {}, renderCoverImageTag, emptyPostsText: "none" });
  expect(html).toContain("№ 13");
  expect(html).toContain("№ 24");
  expect(html).not.toContain("№ 25");
  expect(html).toContain("T&lt;12&gt;");
  expect(html).toContain("/blog/_more/1/24");
  expect(entryList({ ctx: { ...withoutListing, posts: [] }, props: {}, renderCoverImageTag, emptyPostsText: "none <x>" })).toContain("<p>none &lt;x&gt;</p>");
});

it("links product listings by slug and shows the host-formatted price on the matching detail", () => {
  const product = { id: "internal-id", slug: "copper-kettle", title: "Copper & steel", currency: "eur", price: 2375 };
  const ctx: SiteRenderContext = {
    siteTitle: "Catalog & Co", route: "products", posts: [], products: [product], themeName: null, widgetRegions: {},
    widgetInlineResolved: new Map(), mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(), assignedTerms: [],
  };
  const formatMoney = vi.fn(({ money }: { money: { minorUnits: number; currency: string } }) => `${money.currency} <${money.minorUnits}>`);
  expect(productEntryList({ ctx, formatMoney, emptyProductsText: "No stock" })).toBe(
    '<section class="entry-list entry-list--products"><div class="wrap"><ol class="entries"><li class="entry"><a class="entry-link" href="/products/copper-kettle"><span class="entry-index">№ 01</span><h2 class="entry-title">Copper &amp; steel</h2><p class="entry-meta">EUR &lt;2375&gt;</p></a></li></ol></div></section>',
  );
  expect(productEntryContent({ ctx: { ...ctx, route: "product", product }, formatMoney })).toBe(
    '<div class="wrap"><a class="back" href="/products">← Catalog &amp; Co</a><article class="entry"><h1 class="entry-title">Copper &amp; steel</h1><p class="entry-meta">EUR &lt;2375&gt;</p></article></div>',
  );
  expect(productEntryContent({ ctx: { ...ctx, route: "product" }, formatMoney })).toBe("");
  expect(productEntryList({ ctx: { ...ctx, products: [] }, formatMoney, emptyProductsText: "No <stock>" })).toBe(
    '<section class="entry-list entry-list--products"><div class="wrap"><ol class="entries"><li class="entry entry--empty"><p>No &lt;stock&gt;</p></li></ol></div></section>',
  );
  expect(formatMoney.mock.calls).toEqual([
    [{ money: { minorUnits: 2375, currency: "EUR" } }], [{ money: { minorUnits: 2375, currency: "EUR" } }],
  ]);
});

it("renders an unpaged cover with lazy loading and formats its date in the supplied time zone", () => {
  const post: PostRecord = { id: "post", workspaceId: "ws", title: "Garden & sky", slug: "garden", kind: "post",
    bodyFormat: "doc", bodyHtml: null, bodyJson: {}, featuredMediaId: "cover",
    status: "published", updatedAt: "2026-01-02T01:00:00Z", version: 1 };
  const ctx: SiteRenderContext = {
    siteTitle: "Atlas", route: "home", posts: [post], products: [], themeName: null, widgetRegions: {},
    widgetInlineResolved: new Map(), mediaTransformVersions: new Map([["public", 3]]),
    mediaAssetMetadata: new Map([["cover", { width: 640, height: 480, cssClass: null, htmlAttributes: null, contentType: "image/png", slug: "cover" }]]),
    assignedTerms: [], timeZone: "America/Los_Angeles",
  };
  const renderCoverImageTag = vi.fn(() => '<img class="cover"/>');
  expect(entryList({ ctx, props: { layout: "cards" }, renderCoverImageTag, emptyPostsText: "Empty" })).toBe(
    '<section class="entry-list entry-list--cards"><div class="wrap"><ol class="entries"><li class="entry"><a class="entry-link" href="/garden"><img class="cover"/><span class="entry-index">№ 01</span><h2 class="entry-title">Garden &amp; sky</h2><p class="entry-meta">2026-01-01</p></a></li></ol></div></section>',
  );
  expect(renderCoverImageTag.mock.calls).toEqual([[{ image: { url: "/m/cover/public.v3/image.jpg", alt: "Garden & sky", width: 640, height: 480 } }, { loading: "lazy" }]]);
});

it("omits the more link after the final listing batch and shows the empty message past the end", () => {
  const post: PostRecord = { id: "p", workspaceId: "ws", title: "Last", slug: "last", kind: "post", bodyFormat: "doc", bodyHtml: null,
    bodyJson: {}, status: "published", updatedAt: "2026-01-01T00:00:00Z", version: 1 };
  const ctx: SiteRenderContext = { siteTitle: "Site", route: "home", posts: [post], products: [], themeName: null,
    widgetRegions: {}, widgetInlineResolved: new Map(), mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(),
    assignedTerms: [], listing: { pagePath: "/blog", after: 0 } };
  const renderCoverImageTag = vi.fn(() => "unexpected");
  const html = entryList({ ctx, props: {}, renderCoverImageTag, emptyPostsText: "No <posts>" });
  expect(html).toContain('data-jini-listing="1"');
  expect(html).toContain('<h2 class="entry-title">Last</h2>');
  expect(html).not.toContain('/_more/');
  expect(renderCoverImageTag).not.toHaveBeenCalled();
  expect(entryList({ ctx: { ...ctx, listing: { pagePath: "/blog", after: 1 } }, props: {}, renderCoverImageTag, emptyPostsText: "No <posts>" })).toBe(
    '<section class="entry-list entry-list--index"><div class="wrap"><ol class="entries"><li class="entry entry--empty"><p>No &lt;posts&gt;</p></li></ol></div></section>',
  );
});

it("uses the product identity when a legacy product has an empty slug", () => {
  const ctx: SiteRenderContext = { siteTitle: "Shop", route: "products", posts: [],
    products: [{ id: "legacy&7", slug: "", title: "Kettle", price: 900, currency: "usd" }], themeName: null,
    widgetRegions: {}, widgetInlineResolved: new Map(), mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(), assignedTerms: [] };
  const formatMoney = vi.fn(() => "$9.00");
  expect(productEntryList({ ctx, formatMoney, emptyProductsText: "No stock" })).toBe(
    '<section class="entry-list entry-list--products"><div class="wrap"><ol class="entries"><li class="entry"><a class="entry-link" href="/products/legacy&amp;7"><span class="entry-index">№ 01</span><h2 class="entry-title">Kettle</h2><p class="entry-meta">$9.00</p></a></li></ol></div></section>',
  );
  expect(formatMoney.mock.calls).toEqual([[{ money: { minorUnits: 900, currency: "USD" } }]]);
});
