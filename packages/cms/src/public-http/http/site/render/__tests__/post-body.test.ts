import { expect, it, vi } from "vitest";
import { entryContent, renderPostBody } from "../post-body.js";
import type { BodyRenderPorts } from "../body-render-ports.js";
import type { SiteRenderContext } from "../../render-context.js";
import type { PublicPostRecord as PostRecord } from "../../../../../posts/post.js";

it("appends escaped assigned terms after the selected body", () => {
  const post: PostRecord = { id: "p", workspaceId: "ws", title: "Post", slug: "post", kind: "page", bodyFormat: "html", bodyHtml: "<b>authored</b>", bodyJson: {}, status: "published", updatedAt: "2026-01-01T00:00:00Z", version: 1 };
  const ctx: SiteRenderContext = {
    siteTitle: "Site", route: "post", posts: [], products: [], themeName: null, widgetRegions: {}, widgetInlineResolved: new Map(),
    mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(),
    assignedTerms: [{ termId: "t1", termName: "<i>QA</i>", taxonomyName: "Cat&" }, { termId: "t2", termName: "Ops", taxonomyName: "Cat&" }],
  };
  const renderHtmlPageBody = vi.fn(({ html }: { html: string }) => html);
  const renderDocNode = vi.fn(() => "doc");
  const html = renderPostBody({ ctx, post, renderers: { renderHtmlPageBody, renderDocNode } });
  expect(renderHtmlPageBody).toHaveBeenCalledWith({ html: "<b>authored</b>", resolved: undefined });
  expect(renderDocNode).not.toHaveBeenCalled();
  expect(html).toBe(
    '<b>authored</b><div class="entry-terms"><span class="entry-terms__group"><span class="entry-terms__taxonomy">Cat&amp;:</span> <span class="entry-terms__term">&lt;i&gt;QA&lt;/i&gt;</span>, <span class="entry-terms__term">Ops</span></span></div>',
  );
});

it("renders a document entry with the site's calendar day, public byline, and resolved render context", () => {
  const post: PostRecord = {
    id: "post-7", workspaceId: "ws", title: "Night & day", slug: "night-day", kind: "post", bodyFormat: "doc",
    bodyHtml: null, bodyJson: { type: "doc", content: [{ type: "widgetEmbed", attrs: { placementId: "one" } }] },
    status: "published", updatedAt: "2026-04-04T18:00:00Z", publishAt: "2026-05-04T01:20:00Z", version: 1,
    author: "  M. <Moon>  ", showAuthor: true,
  };
  const ctx: SiteRenderContext = {
    siteTitle: "Atlas & Co", route: "post", posts: [], post, products: [], themeName: null, widgetRegions: {},
    widgetInlineResolved: new Map([["one", { componentId: "text", props: { body: "Live widget" } }]]),
    mediaTransformVersions: new Map([["public", 9]]),
    mediaAssetMetadata: new Map([["a1", { width: 320, height: 240, slug: "cover", contentType: "image/png", cssClass: null, htmlAttributes: null }]]),
    assignedTerms: [], timeZone: "America/Los_Angeles",
  };
  const renderDocNode = vi.fn<BodyRenderPorts["renderDocNode"]>(() => "<p>Rendered document</p>");
  const renderers: BodyRenderPorts = { renderDocNode, renderHtmlPageBody: () => { throw new Error("unexpected HTML body"); } };
  expect(entryContent({ ctx, renderers, bylinePrefix: "Written by & " })).toBe(
    '<div class="wrap"><a class="back" href="/">← Atlas &amp; Co</a><article class="entry"><h1 class="entry-title">Night &amp; day</h1><p class="entry-meta">2026-05-03 · <span class="post-author">Written by &amp; M. &lt;Moon&gt;</span></p><div class="prose"><p>Rendered document</p></div></article></div>',
  );
  expect(renderDocNode.mock.calls).toEqual([[
    { node: { type: "doc", content: [{ type: "widgetEmbed", attrs: { placementId: "one" } }] } },
    { inlineResolved: ctx.widgetInlineResolved, mediaTransformVersions: ctx.mediaTransformVersions, mediaAssetMetadata: ctx.mediaAssetMetadata },
  ]]);
  const { post: _post, ...withoutPost } = ctx;
  expect(entryContent({ ctx: withoutPost, renderers, bylinePrefix: "Written by & " })).toBe("");
});

it("projects the cover out of a post body only when its asset resolves", () => {
  const cover = { type: "image", attrs: { assetId: "cover", transformName: "public" } };
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "Body" }] };
  const post: PostRecord = { id: "p", workspaceId: "w", title: "Post", slug: "post", kind: "post", bodyFormat: "doc", bodyHtml: null, bodyJson: { type: "doc", content: [cover, paragraph] }, status: "published", updatedAt: "", author: "Ada", showAuthor: true, version: 1 };
  const ctx: SiteRenderContext = { siteTitle: "Atlas", route: "post", post, posts: [], products: [], themeName: null, widgetRegions: {}, widgetInlineResolved: new Map(), mediaTransformVersions: new Map([["public", 1]]), mediaAssetMetadata: new Map([["cover", { width: 40, height: 30, slug: null, contentType: "image/jpeg", cssClass: null, htmlAttributes: null }]]), assignedTerms: [] };
  const renderDocNode = vi.fn<BodyRenderPorts["renderDocNode"]>(() => "<p>Rendered</p>");
  const renderHtmlPageBody = vi.fn<BodyRenderPorts["renderHtmlPageBody"]>(({ html }) => html);
  const renderers = { renderDocNode, renderHtmlPageBody };
  expect(entryContent({ ctx, renderers, bylinePrefix: "By " })).toContain('<p class="entry-meta"><span class="post-author">By Ada</span></p>');
  expect(renderDocNode.mock.calls[0]?.[0]).toEqual({ node: { type: "doc", content: [paragraph] } });
  renderPostBody({ ctx: { ...ctx, mediaAssetMetadata: new Map() }, post, renderers });
  expect(renderDocNode.mock.calls[1]?.[0]).toEqual({ node: { type: "doc", content: [cover, paragraph] } });
  expect(renderPostBody({ ctx, post: { ...post, bodyFormat: "html", bodyHtml: null }, renderers })).toBe("");
  expect(renderHtmlPageBody.mock.calls).toEqual([[{ html: "", resolved: undefined }]]);
  expect(post.bodyJson).toEqual({ type: "doc", content: [cover, paragraph] });
});

it("omits a private author from the entry header while retaining its date and body", () => {
  const post: PostRecord = { id: "p", workspaceId: "w", title: "Post", slug: "post", kind: "page", bodyFormat: "html", bodyHtml: "<p>Body</p>", bodyJson: {}, status: "published", updatedAt: "2026-01-02T00:00:00Z", author: "Private author", showAuthor: false, version: 1 };
  const ctx: SiteRenderContext = { siteTitle: "Atlas", route: "post", post, posts: [], products: [], themeName: null, widgetRegions: {}, widgetInlineResolved: new Map(), mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(), assignedTerms: [], timeZone: "UTC" };
  expect(entryContent({ ctx, bylinePrefix: "By ", renderers: { renderHtmlPageBody: ({ html }) => html, renderDocNode: () => { throw new Error("unexpected document"); } } })).toBe('<div class="wrap"><a class="back" href="/">← Atlas</a><article class="entry"><h1 class="entry-title">Post</h1><p class="entry-meta">2026-01-02</p><div class="prose"><p>Body</p></div></article></div>');
});
