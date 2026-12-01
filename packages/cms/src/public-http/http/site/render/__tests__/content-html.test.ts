import { expect, it, vi } from "vitest";
import { isCollectionListLayout } from "../../../../../entries/site/contracts.js";
import { createContentHtmlRenderer } from "../content-html.js";
import type { DocNodeHost } from "../doc/doc-render-contract.js";
import type { WidgetRenderHost } from "../widgets/widget-render-contract.js";
import type { SiteRenderContext } from "../../render-context.js";

it.each([undefined, { id: "not-an-array" }])("renders an empty taxonomy when terms are %j", terms => {
  const renderer = createContentHtmlRenderer({
    docHost: {} as DocNodeHost, widgetHost: {} as WidgetRenderHost,
    taxonomyAttributes: { section: "data-taxonomy", list: "data-list", term: "data-term", label: "data-label" },
    newMarkerToken: () => { throw new Error("unexpected marker allocation"); },
  });
  expect(renderer.renderWidgetIr({ ir: { componentId: "taxonomy-list", props: {
    id: "topics", name: "Topics", ...(terms === undefined ? {} : { terms }),
  } } })).toBe('<section data-taxonomy="topics" aria-label="Topics"></section>');
});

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

it("dispatches each resolved widget vocabulary and lets post titles render through document nodes", () => {
  const unexpected = () => { throw new Error("unexpected host operation"); };
  const docHost: DocNodeHost = {
    media: { renderImageTag: unexpected, renderVideoTag: unexpected, mediaPublicPath: unexpected, mediaUrlKey: unexpected, isPlausibleMediaRefId: unexpected, plausibleMediaRefId: unexpected },
    attributes: { resolveEmbedHtmlAttributes: unexpected, formatHtmlAttributes: () => "", omitKey: unexpected },
    safeUrl: { safeImageSrc: () => "https://images.example.test/one.png", extractYoutubeVideoId: unexpected },
    classes: { mediaPlaceholder: { box: "media", label: "label" }, contentPlaceholder: { box: "deep", label: "label" }, youtubeEmbed: "youtube", postMention: "mention", widgetEmbed: "embed" },
  };
  const widgetHost: WidgetRenderHost = {
    entries: { classes: { socialList: "social", socialLink: "social-link", recentList: "recent", entrySummary: "entry", empty: "empty" },
      collectionListFaqPage: "faq-page", entryListAttribute: "data-list", isCollectionListLayout,
      renderEntryList: unexpected, renderEntryListStructuredData: () => "" },
    postContent: { classes: { header: "header", meta: "meta", body: "body" }, postDisplayDateIso: () => "", formatDateLabel: unexpected },
    media: { noMarkerAttributes: [], report: unexpected,
      media: { renderImageTag: unexpected, renderVideoTag: unexpected, mediaPublicPath: unexpected, mediaUrlKey: unexpected, plausibleMediaRefId: unexpected },
      renderGallery: ({ renderImage }) => renderImage({ image: { src: "https://images.example.test/one.png", alt: "One" }, media: undefined }),
      renderMediaRawHtml: unexpected },
    contactForm: { newOccurrenceId: () => "one", presentation: {
      formClass: "form", errorClass: "error", widgetClass: "widget", contactFormClass: "contact", successExtraClass: "success", errorExtraClass: "failure", submitLabel: "Send", successMessageFallback: "Thanks", baselineStyle: "BASE", rangeReadoutScript: "RANGE",
      fieldClasses: { fieldClass: "field", fieldHelpClass: "help", errorClass: "error", fieldCheckboxClass: "checkbox" }, hooks: { field: "data-field", form: "data-form", success: "data-success", error: "data-error" },
    }, forms: { renderHtmlForm: () => "<form>Contact</form>", stampFormFieldMaxLengths: ({ html }) => html, fieldMaxChars: () => undefined,
      renderFormCollection: unexpected, renderFormSuccessSlot: unexpected, renderFormErrorSlot: unexpected, renderHtmlFormBody: unexpected, renderFormSchemaHash: unexpected } },
  };
  const renderer = createContentHtmlRenderer({ docHost, widgetHost, taxonomyAttributes: { section: "data-taxonomy", list: "data-list", term: "data-term", label: "data-label" }, newMarkerToken: unexpected });
  expect(renderer.renderWidgetIr({ ir: { componentId: "social-links", props: { links: [{ platform: "News & notes", url: "/news" }] } } })).toBe('<ul class="social"><li><a class="social-link" href="/news">News &amp; notes</a></li></ul>');
  expect(renderer.renderWidgetIr({ ir: { componentId: "recent-entries", props: { layout: "list" }, children: [{ componentId: "entry-summary", props: { title: "One", href: "/one" } }] } })).toBe('<ul class="recent"><li class="entry"><a href="/one">One</a></li></ul>');
  expect(renderer.renderWidgetIr({ ir: { componentId: "entry-summary", props: { title: "One", slug: "one" } } })).toBe('<li class="entry"><a href="/one">One</a></li>');
  expect(renderer.renderWidgetIr({ ir: { componentId: "menu", props: { mode: "html", title: "Browse", html: "<a href='/news'>News</a>" } } })).toBe('<nav class="widget widget-menu"><h3 class="widget-menu-title">Browse</h3><a href=\'/news\'>News</a></nav>');
  expect(renderer.renderWidgetIr({ ir: { componentId: "taxonomy-list", props: { id: "topics", name: "Topics & news", hierarchical: true, terms: [null, { id: "root", name: "Root" }, { id: "child", name: "Child <term>", parentId: "root" }] } } })).toBe('<section data-taxonomy="topics" aria-label="Topics &amp; news"><ul data-list data-depth="0"><li data-term="root" data-depth="0"><span data-label>Root</span><ul data-list data-depth="1"><li data-term="child" data-depth="1"><span data-label>Child &lt;term&gt;</span></li></ul></li></ul></section>');
  expect(renderer.renderWidgetIr({ ir: { componentId: "contact-form", props: { slug: "contact", mode: "html" } } })).toBe('BASE<form>Contact</form>');
  for (const componentId of ["media", "gallery"]) {
    expect(renderer.renderWidgetIr({ ir: { componentId, props: {} } })).toBe('<img src="https://images.example.test/one.png" alt="One" loading="lazy" />');
  }
  expect(renderer.renderWidgetIr({ ir: { componentId: "post-content", props: { title: "Old", bodyJson: { type: "doc", content: [
    { type: "title", content: [{ type: "text", text: "New & title", marks: [{ type: "bold" }] }] },
    { type: "paragraph", content: [{ type: "text", text: "Body" }] },
  ] } } } })).toBe('<div class="header"><h1><strong>New &amp; title</strong></h1></div><div class="body"><p>Body</p></div>');
});
