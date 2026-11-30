import { expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { createContentHtmlRenderer } from "../content-html.js";
import type { DocNodeHost } from "../doc/doc-render-contract.js";
import type { ContactFormWidgetHost, WidgetRenderHost } from "../widgets/widget-render-contract.js";
import type { SiteRenderContext } from "../../render-context.js";
import { renderImageTag, renderVideoTag } from "../../../../../widgets/media-tags.js";
import { resolveEmbedHtmlAttributes, formatHtmlAttributes, omitKey } from "../../../../../widgets/media-attributes.js";
import { isPlausibleMediaRefId, plausibleMediaRefId } from "../../../../../widgets/markers/index.js";
import { renderGallery } from "../../../../../widgets/html/gallery-render.js";
import { renderMediaRawHtml } from "../../../../../widgets/html/media-html.js";
import { safeImageSrc, extractYoutubeVideoId } from "../../../../../html/site/safe-url.js";
import { renderEntryList, renderEntryListStructuredData } from "../../../../../listing/index.js";
import { isCollectionListLayout } from "../../../../../entries/site/contracts.js";
import { renderFormCollection, renderHtmlForm, renderHtmlFormBody, renderFormSchemaHash } from "../../../../../forms/html-render.js";
import { stampFormFieldMaxLengths, renderFormSuccessSlot, renderFormErrorSlot } from "../../../../../forms/form-controls.js";
import { fieldMaxChars } from "../../../../../forms/field-length-caps.js";

const taxonomyAttributes = { section: "data-taxonomy", list: "data-list", term: "data-term", label: "data-label" };
const presentation: ContactFormWidgetHost["presentation"] = {
  formClass: "host-form", errorClass: "host-error", widgetClass: "host-widget", contactFormClass: "host-contact",
  successExtraClass: "host-success", errorExtraClass: "host-failure", submitLabel: "Send",
  successMessageFallback: "Thanks", baselineStyle: "", rangeReadoutScript: "",
  fieldClasses: { fieldClass: "host-field", fieldHelpClass: "host-help", errorClass: "host-inline-error", fieldCheckboxClass: "host-checkbox" },
  hooks: { field: "data-host-field", form: "data-host-form", success: "data-host-success", error: "data-host-error" },
};

/** Bind real domain renderers at the same seam as a host. Only URL/date/id policy is deterministic. */
function fixture(_required: Record<string, never>) {
  const media: DocNodeHost["media"] = {
    renderImageTag, renderVideoTag, isPlausibleMediaRefId, plausibleMediaRefId,
    mediaUrlKey: ({ id, slug }) => slug ?? id,
    mediaPublicPath: ({ key, variant }) => `/media/${key}/${variant.kind}`,
  };
  const docHost: DocNodeHost = {
    media, attributes: { resolveEmbedHtmlAttributes, formatHtmlAttributes, omitKey },
    safeUrl: { safeImageSrc: ({ value }) => safeImageSrc({ value, isPrivatePath: (path) => path.startsWith("/admin/") }), extractYoutubeVideoId },
    classes: {
      mediaPlaceholder: { box: "host-media-missing", label: "host-media-label" },
      contentPlaceholder: { box: "host-depth", label: "host-depth-label" },
      youtubeEmbed: "host-youtube", postMention: "host-mention", widgetEmbed: "host-embed",
    },
  };
  let occurrence = 0;
  const report = vi.fn<WidgetRenderHost["media"]["report"]>();
  const widgetHost: WidgetRenderHost = {
    media: { media, noMarkerAttributes: [], renderGallery, renderMediaRawHtml, report },
    entries: {
      renderEntryList, renderEntryListStructuredData, isCollectionListLayout, collectionListFaqPage: "faq-page",
      entryListAttribute: "data-host-entries",
      classes: { socialList: "host-social", socialLink: "host-link", recentList: "host-recent", entrySummary: "host-entry", empty: "host-empty" },
    },
    postContent: {
      classes: { header: "host-header", meta: "host-meta", body: "host-body" },
      postDisplayDateIso: ({ publishAt, updatedAt }) => publishAt ?? updatedAt, formatDateLabel: ({ iso }) => `Date ${iso}`,
    },
    contactForm: {
      forms: { renderFormCollection, renderHtmlForm, renderHtmlFormBody, renderFormSchemaHash, stampFormFieldMaxLengths, renderFormSuccessSlot, renderFormErrorSlot, fieldMaxChars },
      presentation, newOccurrenceId: () => String(++occurrence),
    },
  };
  const renderer = createContentHtmlRenderer({ docHost, widgetHost, taxonomyAttributes, newMarkerToken: () => "TOKEN" });
  return { renderer, report };
}

it("dispatches social links through the host classes and refuses unsafe link targets", () => {
  const { renderer } = fixture({});
  expect(renderer.renderWidgetIr({ ir: { componentId: "social-links", props: { links: [
    { platform: "News & updates", url: "https://example.test/news?a=1&b=2" },
    { platform: "<Bad>", url: "javascript:alert(1)" }, null,
  ] } } })).toBe(
    '<ul class="host-social"><li><a class="host-link" href="https://example.test/news?a=1&amp;b=2">News &amp; updates</a></li>' +
    '<li><a class="host-link" href="#">&lt;Bad&gt;</a></li></ul>',
  );
});

it("renders recent entries with resolved routes and keeps entries without public routes as text", () => {
  const { renderer } = fixture({});
  expect(renderer.renderWidgetIr({ ir: {
    componentId: "recent-entries", props: { layout: "list" }, children: [
      { componentId: "entry-summary", props: { title: "Visible & linked", href: "/posts/visible" } },
      { componentId: "entry-summary", props: { title: "<No route>", href: null } },
    ],
  } })).toBe('<ul class="host-recent"><li class="host-entry"><a href="/posts/visible">Visible &amp; linked</a></li><li class="host-entry">&lt;No route&gt;</li></ul>');
});

it("dispatches standalone entry summaries without turning a forged slug into an external route", () => {
  const { renderer } = fixture({});
  expect(renderer.renderWidgetIr({ ir: { componentId: "entry-summary", props: { slug: "hello-world", title: "Hello & welcome" } } }))
    .toBe('<li class="host-entry"><a href="/hello-world">Hello &amp; welcome</a></li>');
  expect(renderer.renderWidgetIr({ ir: { componentId: "entry-summary", props: { slug: "/evil.test", title: "Still visible" } } }))
    .toBe('<li class="host-entry"><a href="#">Still visible</a></li>');
});

it("dispatches menu trees while preserving unavailable items and safe new-tab attributes", () => {
  const { renderer } = fixture({});
  expect(renderer.renderWidgetIr({ ir: { componentId: "menu", props: { title: "Read & learn", items: [
    { label: "Guide", href: "/guide", available: true, attrs: { openInNewTab: true }, children: [
      { label: "<Draft>", href: "/draft", available: false },
    ] },
  ] } } })).toBe(
    '<nav class="widget widget-menu"><h3 class="widget-menu-title">Read &amp; learn</h3><ul>' +
    '<li><a href="/guide" rel="noopener noreferrer" target="_blank">Guide</a><ul><li><span class="widget-menu-item--unavailable">&lt;Draft&gt;</span></li></ul></li></ul></nav>',
  );
});

it("normalizes taxonomy JSON and renders live children even when their parents are missing", () => {
  const { renderer } = fixture({});
  expect(renderer.renderWidgetIr({ ir: { componentId: "taxonomy-list", props: {
    id: 'topics"', name: "Topics & tags", hierarchical: true, terms: [
      null, 7, [], { id: "root", name: "<Root>", parentId: null },
      { id: "child", name: "Child", parentId: "root" }, { id: "orphan", name: "Orphan", parentId: "gone" },
      { id: "numeric", name: "No parent", parentId: 7 },
    ],
  } } })).toBe(
    '<section data-taxonomy="topics&quot;" aria-label="Topics &amp; tags"><ul data-list data-depth="0">' +
    '<li data-term="root" data-depth="0"><span data-label>&lt;Root&gt;</span><ul data-list data-depth="1">' +
    '<li data-term="child" data-depth="1"><span data-label>Child</span></li></ul></li>' +
    '<li data-term="orphan" data-depth="0"><span data-label>Orphan</span></li>' +
    '<li data-term="numeric" data-depth="0"><span data-label>No parent</span></li></ul></section>',
  );
});

it("uses flat taxonomy output unless hierarchy is the literal boolean true", () => {
  const { renderer } = fixture({});
  const html = renderer.renderWidgetIr({ ir: { componentId: "taxonomy-list", props: {
    id: 7, name: null, hierarchical: "true", terms: [{ id: "a", name: "A" }, { id: "b", name: "B", parentId: "a" }],
  } } });
  expect(html).toBe('<section data-taxonomy="" aria-label=""><ul data-list data-depth="0"><li data-term="a" data-depth="0"><span data-label>A</span></li><li data-term="b" data-depth="0"><span data-label>B</span></li></ul></section>');
  expect(renderer.renderWidgetIr({ ir: { componentId: "taxonomy-list", props: { id: "empty", name: "Empty", terms: {} } } }))
    .toBe('<section data-taxonomy="empty" aria-label="Empty"></section>');
});

it("renders an embedded post with its authored title marks, resolved widget, and managed image", () => {
  const { renderer } = fixture({});
  expect(renderer.renderWidgetIr({ ir: { componentId: "post-content", props: {
    title: "Old title", publishAt: "2026-11-30", updatedAt: "2026-11-29", bodyJson: { type: "doc", content: [
      { type: "title", attrs: { textAlign: "center" }, content: [{ type: "text", text: "New & title", marks: [{ type: "bold" }] }] },
      { type: "paragraph", content: [{ type: "text", text: "A <body>" }] },
      { type: "widgetEmbed", attrs: { placementId: "inline" } },
      { type: "image", attrs: { assetId: "a7", transformName: "public", alt: "Hill & sky" } },
    ] },
    inlineWidgets: { inline: { componentId: "text", props: { body: "Live & current" } } },
    mediaTransformVersions: { public: 8 },
    mediaAssetMetadata: { a7: { slug: "hill", contentType: "image/png", width: 320, height: 200 } },
  } } })).toBe(
    '<div class="host-header"><h1 style="text-align:center"><strong>New &amp; title</strong></h1>' +
    '<div class="host-meta"><time datetime="2026-11-30">Date 2026-11-30</time></div></div>' +
    '<div class="host-body"><p>A &lt;body&gt;</p><div class="widget widget-text">Live &amp; current</div>' +
    '<img src="/media/hill/transform" alt="Hill &amp; sky" width="320" height="200" loading="lazy"></div>',
  );
});

it("keeps body-only embedded posts free of a second title and header", () => {
  const { renderer } = fixture({});
  expect(renderer.renderWidgetIr({ ir: { componentId: "post-content", props: {
    title: "Hidden", header: false, bodyJson: { type: "doc", content: [
      { type: "title", content: [{ type: "text", text: "Also hidden" }] },
      { type: "paragraph", content: [{ type: "text", text: "Visible" }] },
    ] },
  } } })).toBe('<div class="host-body"><p>Visible</p></div>');
});

it.each(["gallery", "media"])("dispatches %s through the gallery adapter and retains the document URL policy", (componentId) => {
  const { renderer } = fixture({});
  const html = renderer.renderWidgetIr({ ir: { componentId, props: {
    config: { layout: "grid", images: [
      { src: "https://images.example.test/field.png", alt: "Field & sky" },
      { src: "https://site.example.test/admin/private.png", alt: "Private preview" },
      { mediaId: "a7", alt: "Managed" },
    ] },
    media: { a7: { assetId: "a7", slug: "hill", transformName: "public", version: 8 } },
  } } });
  const dom = new JSDOM(html);
  try {
    expect([...dom.window.document.querySelectorAll("img")].map((image) => ({ src: image.getAttribute("src"), alt: image.alt, srcset: image.getAttribute("srcset") }))).toEqual([
      { src: "https://images.example.test/field.png", alt: "Field & sky", srcset: null },
      { src: "/media/hill/transform", alt: "Managed", srcset: "/media/hill/transform 1x" },
    ]);
    expect(dom.window.document.querySelector(".host-media-label")?.textContent).toBe("Private preview");
    expect(html).not.toContain("/admin/private.png");
  } finally { dom.window.close(); }
});

it("resolves authored media HTML through the canonical tag renderer and reports refused content", () => {
  const { renderer, report } = fixture({});
  const html = renderer.renderWidgetIr({ ir: { componentId: "media", props: {
    config: { mode: "html", html: '<script>secret()</script><img data-media-slug="hill"><p>{{media:missing}}</p><b>Kept</b>' },
    media: { hill: { assetId: "a7", slug: "hill", transformName: "public", version: 8, alt: "Hill & sky" } },
  } } });
  const dom = new JSDOM(html);
  try {
    const image = dom.window.document.querySelector("img");
    expect(image?.getAttribute("src")).toBe("/media/hill/transform");
    expect(image?.getAttribute("srcset")).toBe("/media/hill/transform 1x");
    expect(image?.alt).toBe("Hill & sky");
    expect(dom.window.document.querySelector("b")?.textContent).toBe("Kept");
    expect(dom.window.document.querySelector("script")).toBeNull();
    expect(dom.window.document.querySelector("p")).toBeNull();
    expect(report.mock.calls.map(([event]) => [event.code, JSON.parse(event.detail)])).toEqual([
      ["raw-html-dropped", { script: 1 }], ["unknown-media-slug", { slug: "missing" }],
    ]);
  } finally { dom.window.close(); }
});

it("allocates distinct labeled controls for repeated contact-form embeds without changing their submit target", () => {
  const { renderer } = fixture({});
  const form = { componentId: "contact-form", props: { slug: "contact", fields: [{ id: "email", name: "email", label: "Your email", type: "email", required: true }] } };
  const ctx: SiteRenderContext = {
    siteTitle: "Site", route: "home", posts: [], products: [], themeName: null, assignedTerms: [],
    widgetInlineResolved: new Map(), mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(),
    widgetRegions: { footer: [form, form] },
  };
  const dom = new JSDOM(renderer.renderWidgetRegion({ ctx, regionKey: "footer" }));
  try {
    const forms = [...dom.window.document.querySelectorAll("form")];
    expect(forms.map((element) => [element.getAttribute("action"), element.getAttribute("method"), element.getAttribute("data-form-slug")]))
      .toEqual([["/forms/contact/submit", "post", "contact"], ["/forms/contact/submit", "post", "contact"]]);
    expect(forms.map((element) => element.querySelector<HTMLInputElement>('input[name="email"]')?.id))
      .toEqual(["widget-contact-1-email", "widget-contact-2-email"]);
    for (const element of forms) {
      const input = element.querySelector<HTMLInputElement>('input[name="email"]');
      expect(input?.required).toBe(true);
      expect(input?.maxLength).toBe(100);
      expect(element.querySelector("label")?.htmlFor).toBe(input?.id);
    }
  } finally { dom.window.close(); }
});
