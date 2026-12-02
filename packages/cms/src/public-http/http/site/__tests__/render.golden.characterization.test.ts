import { siteHeader, siteFooter } from "../render/components/layout.js";
import { EMPTY_INLINE_RESOLVED, EMPTY_MEDIA_TRANSFORM_VERSIONS, EMPTY_MEDIA_ASSET_METADATA } from "../render/doc/doc-nodes.js";
import { expect, it, vi } from 'vitest';
import { renderSite, type RenderSiteRequired } from '../render-site.js';

it('transforms managed bodies before collecting assets and bypasses the shell for complete static home', async () => {
  const order: string[] = [];
  const required: RenderSiteRequired = {
    siteHeader, siteFooter, EMPTY_INLINE_RESOLVED, EMPTY_MEDIA_TRANSFORM_VERSIONS, EMPTY_MEDIA_ASSET_METADATA,
    theme: null, route: 'home', siteTitle: 'Site', posts: [], footerCredit: 'credit', renderScriptAssets: () => '',
    resolveTemplateId: () => null, resolveLiquidTemplateId: () => null, resolveHandlebarsTemplateId: () => null,
    loadLiquidSandbox: async () => ({ renderLiquidInSandbox: async () => '' }), loadHandlebarsSandbox: async () => ({ renderHandlebarsInSandbox: async () => '' }), renderBlock: () => '',
    renderStaticPage: () => '<!doctype html><html><head></head><body>static</body></html>',
    injectSiteAssistantIntoStaticPage: ({ html }) => html,
    entryContent: () => '', entryList: () => 'body', productEntryContent: () => '', productEntryList: () => '',
    pageShell: ({ body, documentAssets }) => { order.push('shell'); return `${body}${documentAssets.head}`; },
    transformBody: async ({ html }) => { order.push('transform'); return html + ' transformed'; },
    renderAssets: async () => { order.push('assets'); return { head: '<meta name="asset">', body: '' }; },
  };
  const managed = await renderSite(required);
  expect(managed).toContain('body');
  expect(managed).toMatch(/ transformed<meta name="asset">$/);
  expect(order).toEqual(['transform', 'assets', 'shell']);
  order.length = 0;
  required.theme = { manifest: { name: 'Static', tier: 'static' }, templates: {}, liquidTemplates: {}, handlebarsTemplates: {} };
  expect(await renderSite(required)).toBe('<!doctype html><html><head><meta name="asset"></head><body>static</body></html>');
  expect(order).toEqual(['assets']);
});

function themed(tier: string): RenderSiteRequired {
  return {
    siteHeader, siteFooter, EMPTY_INLINE_RESOLVED, EMPTY_MEDIA_TRANSFORM_VERSIONS, EMPTY_MEDIA_ASSET_METADATA,
    theme: { manifest: { tier, name: "Theme" }, templates: { post: { component: "block" } },
      liquidTemplates: { post: "live liquid", preview: "preview liquid" }, handlebarsTemplates: { post: "live hbs" } },
    route: "post", siteTitle: "Site", posts: [], footerCredit: "credit", renderScriptAssets: () => "asset head",
    post: { id: "p", workspaceId: "ws", title: "Article", slug: "article", kind: "post", status: "published",
      bodyFormat: "doc", bodyHtml: null, bodyJson: {}, version: 1, updatedAt: "2026-11-26" },
    resolveTemplateId: ({ route, templates }) => route in templates ? route : undefined,
    resolveLiquidTemplateId: ({ route, liquidTemplates }) => route in liquidTemplates ? route : undefined,
    resolveHandlebarsTemplateId: ({ route, handlebarsTemplates }) => route in handlebarsTemplates ? route : undefined,
    loadLiquidSandbox: async () => ({ renderLiquidInSandbox: async ({ source, ctx }) => `Liquid: ${source} / ${ctx.post?.id}` }),
    loadHandlebarsSandbox: async () => ({ renderHandlebarsInSandbox: async ({ source, ctx }) => `Handlebars: ${source} / ${ctx.post?.id}` }),
    renderBlock: ({ node, ctx }) => `Blocks: ${JSON.stringify(node)} / ${ctx.post?.id}`,
    renderStaticPage: () => undefined, injectSiteAssistantIntoStaticPage: ({ html }) => html,
    entryContent: () => '<main>Fallback article</main>', entryList: () => '<main>Fallback list</main>',
    productEntryContent: () => '', productEntryList: () => '',
    pageShell: ({ title, body, documentAssets }) => `<title>${title}</title>${documentAssets.head}|${body}`,
  };
}

it("resolves live Liquid but uses the explicitly requested preview template instead when supplied", async () => {
  const required = themed("templated");
  expect(await renderSite(required)).toBe("<title>Article — Site</title>asset head|Liquid: live liquid / p");
  expect(await renderSite({ ...required, liquidTemplateIdOverride: "preview" }))
    .toBe("<title>Article — Site</title>asset head|Liquid: preview liquid / p");
  const missing = await renderSite({ ...required, liquidTemplateIdOverride: "missing" });
  expect(missing).toContain("<main>Fallback article</main>");
  expect(missing).not.toContain("Liquid:");
});

it("renders a Handlebars template and safely falls back for missing templates and sandbox errors", async () => {
  const required = themed("handlebars");
  expect(await renderSite(required)).toBe("<title>Article — Site</title>asset head|Handlebars: live hbs / p");
  const missing = await renderSite({ ...required, resolveHandlebarsTemplateId: () => null });
  expect(missing).toContain("<main>Fallback article</main>");
  expect(missing).not.toContain("Handlebars:");
  for (const tier of ["handlebars", "templated"]) {
    const unavailable = async () => { throw new Error("renderer <offline>"); };
    const html = await renderSite({ ...themed(tier), loadHandlebarsSandbox: unavailable, loadLiquidSandbox: unavailable });
    expect(html).toContain("<!-- theme render error: renderer &lt;offline&gt; -->");
    expect(html).toContain("<main>Fallback article</main>");
  }
});

it("renders a declarative block with the route context and falls back for a missing block", async () => {
  const required = themed("declarative");
  expect(await renderSite(required)).toBe('<title>Article — Site</title>asset head|Blocks: {"component":"block"} / p');
  const missing = await renderSite({ ...required, resolveTemplateId: () => null });
  expect(missing).toContain("<main>Fallback article</main>");
  expect(missing).not.toContain("Blocks:");
});

it("merges theme and host scripts in order without leaking consent-managed scripts into the default asset renderer", async () => {
  const required = themed("declarative");
  const theme = required.theme!;
  const renderScriptAssets = vi.fn<RenderSiteRequired["renderScriptAssets"]>(({ scripts }) =>
    scripts.map(({ src }) => `<script src="${src}"></script>`).join(""));
  const html = await renderSite({ ...required, theme: { ...theme, manifest: { ...theme.manifest,
    scripts: [{ src: "/theme.js" }, { src: "/analytics.js", consent: ["analytics"] }] } },
    scripts: [{ src: "/host.js" }, { src: "/ads.js", consent: ["marketing"] }], renderScriptAssets });
  expect(renderScriptAssets).toHaveBeenCalledExactlyOnceWith({ scripts: [{ src: "/theme.js" }, { src: "/host.js" }] });
  expect(html).toBe('<title>Article — Site</title><script src="/theme.js"></script><script src="/host.js"></script>|Blocks: {"component":"block"} / p');
});

it("forwards the supplied widget, media, listing and time-zone context to the declarative renderer", async () => {
  const required = themed("declarative");
  const renderBlock = vi.fn<RenderSiteRequired["renderBlock"]>(() => "<main>Resolved block</main>");
  const product = { id: "kettle", slug: "copper-kettle", title: "Copper", price: 900 };
  const products = [product];
  const widgets: NonNullable<RenderSiteRequired["widgets"]> = {
    regions: { sidebar: [{ componentId: "notice", props: { text: "Sidebar" } }] },
    inlineResolved: new Map([["inline", { componentId: "notice", props: { text: "Inline" } }]]),
  };
  const mediaTransformVersions = new Map([["public", 3]]);
  const mediaAssetMetadata: NonNullable<RenderSiteRequired["mediaAssetMetadata"]> = new Map([["cover", {
    width: 800, height: 600, cssClass: null, htmlAttributes: null, contentType: "image/png", slug: "cover",
  }]]);
  const assignedTerms = [{ termId: "gardens", termName: "Gardens", taxonomyName: "category" }];
  expect(await renderSite({ ...required, renderBlock, products, product, widgets,
    listing: { pagePath: "/news", after: 12 }, timeZone: "Pacific/Honolulu", mediaTransformVersions, mediaAssetMetadata, assignedTerms })).toBe(
    '<title>Article — Site</title>asset head|<main>Resolved block</main>',
  );
  expect(renderBlock.mock.calls).toEqual([[{ node: { component: "block" }, ctx: {
    siteTitle: "Site", route: "post", posts: [], post: required.post, products, product, themeName: "Theme",
    widgetRegions: widgets.regions, widgetInlineResolved: widgets.inlineResolved, mediaTransformVersions, mediaAssetMetadata,
    assignedTerms, pageHtmlEmbeds: undefined, listing: { pagePath: "/news", after: 12 }, timeZone: "Pacific/Honolulu",
  } }]]);
});

it("returns a static home with authored SEO and no optional asset renderer", async () => {
  const required = themed("static");
  const pageShell = vi.fn(required.pageShell);
  const renderStaticPage = vi.fn<RenderSiteRequired["renderStaticPage"]>(() => '<html><head></head><body>Static home</body></html>');
  const injectSiteAssistantIntoStaticPage = vi.fn<RenderSiteRequired["injectSiteAssistantIntoStaticPage"]>(({ html }) => html);
  expect(await renderSite({ ...required, route: "home", renderStaticPage, pageShell, injectSiteAssistantIntoStaticPage,
    extraHead: '<meta name="description" content="Home">' })).toBe(
    '<html><head><meta name="description" content="Home"></head><body>Static home</body></html>',
  );
  expect(renderStaticPage.mock.calls).toEqual([[{ theme: required.theme, pageId: "index", menus: undefined }]]);
  expect(injectSiteAssistantIntoStaticPage.mock.calls).toEqual([[{
    html: '<html><head><meta name="description" content="Home"></head><body>Static home</body></html>', enabled: false,
  }]]);
  expect(pageShell).not.toHaveBeenCalled();
});

it("passes static menus and the explicit assistant mode while combining SEO and host assets", async () => {
  const required = themed("static");
  const renderStaticPage = vi.fn<RenderSiteRequired["renderStaticPage"]>(() => '<html><head></head><body>Static</body></html>');
  const injectSiteAssistantIntoStaticPage = vi.fn<RenderSiteRequired["injectSiteAssistantIntoStaticPage"]>(({ html, enabled }) => `${html}|${enabled}`);
  const renderAssets = vi.fn<NonNullable<RenderSiteRequired["renderAssets"]>>(async () => ({ head: '<meta name="asset">', body: "" }));
  const staticMenus = { header: [{ id: "news", label: "News", href: "/news", available: true, isCurrent: false, isActive: false, children: [] }] };
  expect(await renderSite({ ...required, route: "home", renderStaticPage, injectSiteAssistantIntoStaticPage, renderAssets, staticMenus,
    siteAssistantEnabled: "vanilla", extraHead: '<meta name="seo">' })).toBe(
    '<html><head><meta name="seo"><meta name="asset"></head><body>Static</body></html>|vanilla',
  );
  expect(renderStaticPage.mock.calls).toEqual([[{ theme: required.theme, pageId: "index", menus: staticMenus }]]);
  expect(renderAssets.mock.calls).toEqual([[{ scripts: [], static: true }]]);
  expect(injectSiteAssistantIntoStaticPage.mock.calls).toEqual([[{
    html: '<html><head><meta name="seo"><meta name="asset"></head><body>Static</body></html>', enabled: "vanilla",
  }]]);
});

it("falls back to a managed home when a static theme has no index document", async () => {
  const required = themed("static");
  const html = await renderSite({ ...required, route: "home" });
  expect(html).toBe('<title>Site</title>asset head|<header class="site-header"><div class="wrap"><a class="wordmark" href="/">Site</a><nav class="site-nav"><a href="/">Home</a></nav></div></header><main>Fallback list</main><footer class="site-footer"><div class="wrap"><span>Site — credit</span><span class="theme-badge">theme: Theme</span></div></footer>');
});

it.each(["home", "post", "products", "product"] as const)("uses the %s fallback on a themeless site", async route => {
  const { post: _post, ...required } = themed("declarative");
  const siteHeader = vi.fn<RenderSiteRequired["siteHeader"]>(() => "<header>Site</header>");
  const siteFooter = vi.fn<RenderSiteRequired["siteFooter"]>(() => "<footer>Credit</footer>");
  const html = await renderSite({ ...required, theme: null, route, siteHeader, siteFooter,
    entryList: () => "<main>Posts</main>", entryContent: () => "<main>Post</main>",
    productEntryList: () => "<main>Products</main>", productEntryContent: () => "<main>Product</main>" });
  const bodies = { home: "Posts", post: "Post", products: "Products", product: "Product" };
  expect(html).toBe(`<title>Site</title>asset head|<header>Site</header><main>${bodies[route]}</main><footer>Credit</footer>`);
  expect(siteHeader.mock.calls).toEqual([[{
    siteTitle: "Site", route, posts: [], post: undefined, products: [], product: undefined, themeName: null,
    widgetRegions: {}, widgetInlineResolved: EMPTY_INLINE_RESOLVED, mediaTransformVersions: EMPTY_MEDIA_TRANSFORM_VERSIONS,
    mediaAssetMetadata: EMPTY_MEDIA_ASSET_METADATA, assignedTerms: [], pageHtmlEmbeds: undefined,
  }, {}]]);
  expect(siteFooter.mock.calls[0]?.[1]).toEqual({ creditText: "credit" });
});

it("uses the fallback body when Liquid has no template id and when a resolved block id has no tree", async () => {
  const liquid = await renderSite({ ...themed("templated"), resolveLiquidTemplateId: () => null });
  expect(liquid).toContain('<main>Fallback article</main>');
  expect(liquid).not.toContain('Liquid:');
  const declarative = await renderSite({ ...themed("declarative"), resolveTemplateId: () => "uninstalled" });
  expect(declarative).toContain('<main>Fallback article</main>');
  expect(declarative).not.toContain('Blocks:');
});
