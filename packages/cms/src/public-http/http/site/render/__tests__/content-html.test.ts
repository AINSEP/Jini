import { expect, it, vi } from "vitest";
import { createContentHtmlRenderer } from "../content-html.js";
import type { DocNodeHost } from "../doc/doc-render-contract.js";
import type { WidgetRenderHost } from "../widgets/widget-render-contract.js";
import type { SiteRenderContext } from "../../render-context.js";
import { formatHtmlAttributes, resolveEmbedHtmlAttributes, omitKey } from "../../../../../widgets/media-attributes.js";
import { renderGallery } from "../../../../../widgets/html/gallery-render.js";
import { renderMediaRawHtml } from "../../../../../widgets/html/media-html.js";
import * as forms from "../../../../../forms/html-render.js";
import { stampFormFieldMaxLengths, renderFormSuccessSlot, renderFormErrorSlot } from "../../../../../forms/form-controls.js";
import { fieldMaxChars } from "../../../../../forms/field-length-caps.js";
import { isCollectionListLayout } from "../../../../../entries/site/contracts.js";

it("shares one injected widget renderer with doc nodes and returns an empty region unchanged", () => {
  const renderImageTag = vi.fn(() => "<host-image/>");
  const renderer = createContentHtmlRenderer({
    docHost: { attributes: {}, classes: {} } as DocNodeHost,
    widgetHost: { media: { media: { renderImageTag, mediaUrlKey: () => "asset", mediaPublicPath: () => "/m/asset", plausibleMediaRefId: () => "asset" }, noMarkerAttributes: [] } } as unknown as WidgetRenderHost,
    taxonomyAttributes: { section: "data-taxonomy", list: "data-list", term: "data-term", label: "data-label" },
    newMarkerToken: () => "TOKEN",
  });
  const ir = { componentId: "media-image", props: { assetId: "asset", transformName: "public", version: 1 } };
  expect(renderer.renderWidgetIr({ ir })).toBe("<host-image/>");
  expect(renderer.renderDocNode({ node: { type: "widgetEmbed", attrs: { placementId: "one" } } }, { inlineResolved: new Map([["one", ir]]) })).toBe("<host-image/>");
  expect(renderImageTag).toHaveBeenCalledTimes(2);
  expect(renderer.renderWidgetRegion({ ctx: { widgetRegions: {} } as SiteRenderContext, regionKey: "empty" })).toBe("");
  const placeholder = renderer.renderWidgetIr({ ir: { componentId: "widget-placeholder", props: {} } });
  for (const componentId of ["toString", "constructor", "__proto__"]) expect(renderer.renderWidgetIr({ ir: { componentId, props: {} } })).toBe(placeholder);
});

it("renders region widgets in order, escaping the region key and text but retaining line breaks", () => {
  const renderer = createContentHtmlRenderer({
    docHost: {} as DocNodeHost,
    widgetHost: {} as WidgetRenderHost,
    taxonomyAttributes: { section: "data-taxonomy", list: "data-list", term: "data-term", label: "data-label" },
    newMarkerToken: () => { throw new Error("unexpected marker allocation"); },
  });
  const ctx: SiteRenderContext = {
    siteTitle: "Atlas", route: "home", posts: [], products: [], themeName: null, widgetInlineResolved: new Map(),
    mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(), assignedTerms: [],
    widgetRegions: {
      'bottom"wide': [{ componentId: "text", props: { body: "One & two\nThree <four>" } }, { componentId: "text", props: { body: "Last" } }],
      other: [{ componentId: "text", props: { body: "Unrelated" } }],
    },
  };
  expect(renderer.renderWidgetRegion({ ctx, regionKey: 'bottom"wide' })).toBe(
    '<div class="widget-region widget-region--bottom&quot;wide"><div class="widget widget-text">One &amp; two<br/>Three &lt;four&gt;</div><div class="widget widget-text">Last</div></div>',
  );
});

it("converts managed document nodes to live Page markers while retaining ordinary text", () => {
  const newMarkerToken = vi.fn(() => "TOKEN");
  const renderer = createContentHtmlRenderer({
    docHost: {} as DocNodeHost,
    widgetHost: {} as WidgetRenderHost,
    taxonomyAttributes: { section: "data-taxonomy", list: "data-list", term: "data-term", label: "data-label" },
    newMarkerToken,
  });
  expect(renderer.renderDocBodyAsPageHtml({
    bodyJson: { type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: "A <live> embed" }] },
      { type: "widgetEmbed", attrs: { widgetEntryId: "widget-7", cssClass: "live-widget" } },
    ] },
  })).toBe('<p>A &lt;live&gt; embed</p><div class="live-widget" data-embed-config=\'{"type":"widget","id":"widget-7"}\'></div>');
  expect(newMarkerToken.mock.calls).toEqual([[{}]]);
});

function composedRenderer(_required: Record<string, never>) {
  const docHost: DocNodeHost = {
    attributes: { formatHtmlAttributes, resolveEmbedHtmlAttributes, omitKey },
    classes: { mediaPlaceholder: { box: "ph", label: "ph-label" }, contentPlaceholder: { box: "deep", label: "deep-label" },
      youtubeEmbed: "yt", postMention: "mention", widgetEmbed: "embed" },
    safeUrl: { safeImageSrc: ({ value }) => typeof value === "string" && value.startsWith("https://") ? value : null,
      extractYoutubeVideoId: () => null },
    media: {
      renderImageTag: ({ src, alt }) => `<img src="${src}" alt="${alt}">`, renderVideoTag: () => "<video/>",
      mediaPublicPath: ({ key }) => `/m/${key}`, mediaUrlKey: ({ id }) => id,
      isPlausibleMediaRefId: ({ value }) => typeof value === "string" && value.length > 0,
      plausibleMediaRefId: ({ value }) => typeof value === "string" && value.length > 0 ? value : undefined,
    },
  };
  const widgetHost: WidgetRenderHost = {
    media: { media: docHost.media, noMarkerAttributes: [], renderGallery, renderMediaRawHtml, report: () => {} },
    entries: { classes: { socialList: "social", socialLink: "social-a", recentList: "recent", entrySummary: "summary", empty: "empty" },
      isCollectionListLayout, collectionListFaqPage: "faq-page", entryListAttribute: "data-entries",
      renderEntryList: () => { throw new Error("unexpected card layout"); }, renderEntryListStructuredData: () => "" },
    postContent: { classes: { header: "post-head", meta: "post-meta", body: "post-body" },
      postDisplayDateIso: () => "", formatDateLabel: () => "" },
    contactForm: { newOccurrenceId: () => "compose", forms: { ...forms, stampFormFieldMaxLengths, renderFormSuccessSlot, renderFormErrorSlot, fieldMaxChars },
      presentation: { formClass: "form", errorClass: "error", widgetClass: "widget", contactFormClass: "contact",
        successExtraClass: "success", errorExtraClass: "failure", submitLabel: "Send", successMessageFallback: "Thanks",
        baselineStyle: "<style>forms</style>", rangeReadoutScript: "<script>range</script>",
        hooks: { field: "data-field", form: "data-form", success: "data-success", error: "data-error" },
        fieldClasses: { fieldClass: "field", fieldHelpClass: "help", errorClass: "error", fieldCheckboxClass: "check" } } },
  };
  return createContentHtmlRenderer({ docHost, widgetHost, newMarkerToken: () => "TOKEN",
    taxonomyAttributes: { section: "data-taxonomy", list: "data-list", term: "data-term", label: "data-label" } });
}

it("dispatches social, recent-entry, summary and menu widgets through their real renderers", () => {
  const renderer = composedRenderer({});
  expect(renderer.renderWidgetIr({ ir: { componentId: "social-links", props: { links: [{ platform: "News", url: "/news" }] } } })).toBe(
    '<ul class="social"><li><a class="social-a" href="/news">News</a></li></ul>',
  );
  expect(renderer.renderWidgetIr({ ir: { componentId: "recent-entries", props: { layout: "list" }, children: [
    { componentId: "entry-summary", props: { title: "News", href: "/news" } },
  ] } })).toBe('<ul class="recent"><li class="summary"><a href="/news">News</a></li></ul>');
  expect(renderer.renderWidgetIr({ ir: { componentId: "entry-summary", props: { title: "Story", slug: "story" } } })).toBe(
    '<li class="summary"><a href="/story">Story</a></li>',
  );
  expect(renderer.renderWidgetIr({ ir: { componentId: "menu", props: { title: "Explore", items: [{ label: "News", href: "/news", available: true }] } } })).toBe(
    '<nav class="widget widget-menu"><h3 class="widget-menu-title">Explore</h3><ul><li><a href="/news">News</a></li></ul></nav>',
  );
});

it("normalizes taxonomy IR and preserves a live child under its parent using host attributes", () => {
  expect(composedRenderer({}).renderWidgetIr({ ir: { componentId: "taxonomy-list", props: { id: "topics", name: "Topics & tags", hierarchical: true,
    terms: [null, 7, { id: "child", name: "<Child>", parentId: "parent" }, { id: "parent", name: "Parent", parentId: 4 }] } } })).toBe(
    '<section data-taxonomy="topics" aria-label="Topics &amp; tags"><ul data-list data-depth="0"><li data-term="parent" data-depth="0"><span data-label>Parent</span><ul data-list data-depth="1"><li data-term="child" data-depth="1"><span data-label>&lt;Child&gt;</span></li></ul></li></ul></section>',
  );
});

it("renders an empty taxonomy shell for malformed terms and flattens a non-hierarchical taxonomy", () => {
  const renderer = composedRenderer({});
  expect(renderer.renderWidgetIr({ ir: { componentId: "taxonomy-list", props: { terms: {} } } })).toBe('<section data-taxonomy="" aria-label=""></section>');
  expect(renderer.renderWidgetIr({ ir: { componentId: "taxonomy-list", props: { id: "tags", name: "Tags", terms: [
    { id: "child", name: "Child", parentId: "parent" }, { id: "parent", name: "Parent" },
  ] } } })).toBe('<section data-taxonomy="tags" aria-label="Tags"><ul data-list data-depth="0"><li data-term="child" data-depth="0"><span data-label>Child</span></li><li data-term="parent" data-depth="0"><span data-label>Parent</span></li></ul></section>');
});

it("dispatches a contact form with the host's hooks and submit action", () => {
  const html = composedRenderer({}).renderWidgetIr({ ir: { componentId: "contact-form", props: { slug: "contact", fields: [
    { id: "message", label: "Message", type: "text", required: true },
  ] } } });
  expect(html).toContain('<style>forms</style>');
  expect(html).toContain('action="/forms/contact/submit"');
  expect(html).toContain('name="message"');
  expect(html).toContain('data-field="message"');
  expect(html).toContain('id="widget-contact-compose-message"');
});

it.each(["gallery", "media"])("renders legacy URL images in a %s through the bound document renderer", componentId => {
  const html = composedRenderer({}).renderWidgetIr({ ir: { componentId, props: { config: {
    layout: "grid", images: [{ src: "https://images.example.test/field.png", alt: "Field & sky" }],
  }, media: {} } } });
  expect(html).toContain('<img src="https://images.example.test/field.png" alt="Field &amp; sky" loading="lazy" />');
});

it("binds post-content title rendering and nested widget resolution to the same document renderer", () => {
  expect(composedRenderer({}).renderWidgetIr({ ir: { componentId: "post-content", props: { title: "Old title", bodyJson: { type: "doc", content: [
    { type: "title", content: [{ type: "text", text: "New & title", marks: [{ type: "bold" }] }] },
    { type: "widgetEmbed", attrs: { placementId: "inline" } },
  ] }, inlineWidgets: { inline: { componentId: "text", props: { body: "Live <text>" } } } } } })).toBe(
    '<div class="post-head"><h1><strong>New &amp; title</strong></h1></div><div class="post-body"><div class="widget widget-text">Live &lt;text&gt;</div></div>',
  );
});
