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


it("passes resolved widgets, listing cursor and site time zone to the theme renderer", async () => {
  const required = themed("declarative");
  const inlineResolved: typeof EMPTY_INLINE_RESOLVED = new Map([["notice", { componentId: "notice", props: { text: "Hello" } }]]);
  const widgets: NonNullable<RenderSiteRequired["widgets"]> = {
    regions: { sidebar: [{ componentId: "notice", props: { text: "Regional" } }] }, inlineResolved,
  };
  const listing = { pagePath: "/archive", after: 17 };
  const renderBlock = vi.fn<RenderSiteRequired["renderBlock"]>(({ ctx }) =>
    `${ctx.listing?.pagePath}:${ctx.listing?.after}|${ctx.timeZone}|${ctx.widgetInlineResolved.get("notice")?.props.text}|${ctx.widgetRegions.sidebar?.[0]?.props.text}`);
  expect(await renderSite({ ...required, widgets, listing, timeZone: "Pacific/Auckland", renderBlock }))
    .toBe("<title>Article — Site</title>asset head|/archive:17|Pacific/Auckland|Hello|Regional");
  expect(renderBlock.mock.calls[0]?.[0].ctx.widgetRegions).toBe(widgets.regions);
  expect(renderBlock.mock.calls[0]?.[0].ctx.widgetInlineResolved).toBe(inlineResolved);
});

it.each(["product", "products"] as const)("a %s route without a theme renders the product fallback", async route => {
  const required = themed("declarative");
  const productEntryContent = vi.fn(() => "<main>One product</main>");
  const productEntryList = vi.fn(() => "<main>Product catalogue</main>");
  const entryContent = vi.fn(() => "wrong article");
  const entryList = vi.fn(() => "wrong posts");
  const html = await renderSite({ ...required, theme: null, route, productEntryContent, productEntryList,
    entryContent, entryList, siteHeader: () => "<header>Store</header>", siteFooter: () => "<footer>Shop</footer>" });
  expect(html).toBe(`<title>Site</title>asset head|<header>Store</header>${route === "product" ? "<main>One product</main>" : "<main>Product catalogue</main>"}<footer>Shop</footer>`);
  expect(productEntryContent).toHaveBeenCalledTimes(route === "product" ? 1 : 0);
  expect(productEntryList).toHaveBeenCalledTimes(route === "products" ? 1 : 0);
  expect(entryContent).not.toHaveBeenCalled();
  expect(entryList).not.toHaveBeenCalled();
});

it("a static theme with no index falls back to the managed home document", async () => {
  const required = themed("static");
  const renderStaticPage = vi.fn<RenderSiteRequired["renderStaticPage"]>(() => undefined);
  const inject = vi.fn<RenderSiteRequired["injectSiteAssistantIntoStaticPage"]>(({ html }) => html);
  const html = await renderSite({ ...required, route: "home", renderStaticPage, injectSiteAssistantIntoStaticPage: inject,
    siteHeader: () => "<header>Site</header>", siteFooter: () => "<footer>Credit</footer>" });
  expect(html).toBe("<title>Site</title>asset head|<header>Site</header><main>Fallback list</main><footer>Credit</footer>");
  expect(renderStaticPage).toHaveBeenCalledExactlyOnceWith({ theme: required.theme, pageId: "index", menus: undefined });
  expect(inject).not.toHaveBeenCalled();
});

it("a complete static home without an asset renderer retains extra head and assistant mode", async () => {
  const required = themed("static");
  const inject = vi.fn<RenderSiteRequired["injectSiteAssistantIntoStaticPage"]>(({ html, enabled }) => `${html}|assistant:${enabled}`);
  const pageShell = vi.fn(required.pageShell);
  const document = "<!doctype html><html><head></head><body>Home</body></html>";
  const result = await renderSite({ ...required, route: "home", renderStaticPage: () => document,
    extraHead: '<meta name="seo">', siteAssistantEnabled: "vanilla", pageShell, injectSiteAssistantIntoStaticPage: inject });
  const expected = '<!doctype html><html><head><meta name="seo"></head><body>Home</body></html>';
  expect(result).toBe(`${expected}|assistant:vanilla`);
  expect(inject).toHaveBeenCalledExactlyOnceWith({ html: expected, enabled: "vanilla" });
  expect(pageShell).not.toHaveBeenCalled();
});

it("Liquid without a resolved template uses the article fallback", async () => {
  const required = themed("templated");
  const renderLiquidInSandbox = vi.fn<Awaited<ReturnType<RenderSiteRequired["loadLiquidSandbox"]>>["renderLiquidInSandbox"]>();
  const html = await renderSite({ ...required, resolveLiquidTemplateId: () => null,
    loadLiquidSandbox: async () => ({ renderLiquidInSandbox }), siteHeader: () => "", siteFooter: () => "" });
  expect(html).toBe("<title>Article — Site</title>asset head|<main>Fallback article</main>");
  expect(renderLiquidInSandbox).not.toHaveBeenCalled();
});
