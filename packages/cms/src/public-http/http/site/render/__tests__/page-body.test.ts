import { expect, it, vi } from "vitest";
import { renderHtmlPageBody } from "../page-body.js";
import type { PublicPostRecord } from "../../../../../posts/post.js";
import type { WidgetRenderIR } from "../../../../../widgets/index.js";

it.each([
  { name: 'no lookup key', config: { type: 'media' }, resolved: new Map<string, Map<string, WidgetRenderIR>>([
    ['media', new Map([['', { componentId: 'media-image', props: { assetId: 'unrelated' } }]])],
  ]) },
  { name: 'no type map', config: { type: 'media', id: 'missing' }, resolved: new Map<string, Map<string, WidgetRenderIR>>() },
  { name: 'no matching asset', config: { type: 'media', id: 'missing' }, resolved: new Map<string, Map<string, WidgetRenderIR>>([
    ['media', new Map([['unrelated', { componentId: 'media-image', props: { assetId: 'unrelated' } }]])],
  ]) },
])('uses the public placeholder for a media marker with $name', ({ config, resolved }) => {
  const renderWidgetIr = vi.fn<Parameters<typeof renderHtmlPageBody>[0]['renderWidgetIr']>(() => '<span>Unavailable</span>');
  const html = `<figure data-embed-config='${JSON.stringify(config)}'>authored fallback</figure>`;
  expect(renderHtmlPageBody({ html, resolved,
    renderWidgetIr, postAuthorForHeader: () => '' })).toBe('<figure><span>Unavailable</span></figure>');
  expect(renderWidgetIr.mock.calls).toEqual([[{ ir: { componentId: 'widget-placeholder', props: {} } }]]);
});

it("retains unowned and keyless content and keeps duplicate occurrences independent", () => {
  const ir: WidgetRenderIR = { componentId: "post-content", props: { header: true } };
  const html = `<nav data-embed-config='{"type":"menu","id":"nav"}'>menu</nav><main data-embed-config='{"type":"content"}'>body</main><div data-embed-config='{"type":"content","id":"p","header":false}'></div><div data-embed-config='{"type":"content","id":"p","header":true}'></div>`;
  const rendered = renderHtmlPageBody({ html, resolved: new Map([["content", new Map([["p", ir]])]]), renderWidgetIr: ({ ir }) => `<b>${String(ir.props.header)}</b>`, postAuthorForHeader: () => "" });
  expect(rendered).toContain(`<nav data-embed-config='{"type":"menu","id":"nav"}'>menu</nav>`);
  expect(rendered).toContain(`<main data-embed-config='{"type":"content"}'>body</main>`);
  expect(rendered).toContain("<div><b>false</b></div><div><b>true</b></div>");
  expect(ir.props.header).toBe(true);
});

it("applies the byline only to the current content marker, preferring its authored id over slug", () => {
  const html = `<div data-embed-config='{"type":"content","id":"other","slug":"main"}'></div><div data-embed-config='{"type":"content","slug":"main"}'></div>`;
  const post = { id: "p-main", slug: "main", author: "M. Moon", showAuthor: true };
  const resolved = new Map([["content", new Map<string, WidgetRenderIR>([
    ["other", { componentId: "post-content", props: { title: "Another" } }],
    ["main", { componentId: "post-content", props: { title: "Current" } }],
  ])]]);
  const postAuthorForHeader = vi.fn<Parameters<typeof renderHtmlPageBody>[0]["postAuthorForHeader"]>(() => "<span>Credit M. Moon</span>");
  const renderWidgetIr: Parameters<typeof renderHtmlPageBody>[0]["renderWidgetIr"] = ({ ir }) => {
    expect(ir.componentId).toBe("post-content");
    return `<h1>${String(ir.props.title)}</h1>${String(ir.props.postAuthorByline ?? "")}`;
  };
  expect(renderHtmlPageBody({ html, resolved, renderWidgetIr, postAuthorForHeader }, { postAuthor: post })).toBe(
    "<div><h1>Another</h1></div><div><h1>Current</h1><span>Credit M. Moon</span></div>",
  );
  expect(postAuthorForHeader.mock.calls).toEqual([[{ html, post }]]);
});

it("drops missing widget occurrences but gives unresolved content a public placeholder", () => {
  const html = `<div data-embed-config='{"type":"widget","slug":"deleted-widget"}'></div><div data-embed-config='{"type":"content","id":"missing-post"}'></div>`;
  const renderWidgetIr = vi.fn<Parameters<typeof renderHtmlPageBody>[0]["renderWidgetIr"]>(() => "<span>Unavailable</span>");
  expect(renderHtmlPageBody({
    html, resolved: undefined, renderWidgetIr,
    postAuthorForHeader: () => { throw new Error("unexpected byline request"); },
  })).toBe("<div><span>Unavailable</span></div>");
  expect(renderWidgetIr.mock.calls).toEqual([[{ ir: { componentId: "widget-placeholder", props: {} } }]]);
});

it("retains canonical plugin stamps separately from unknown-plugin fallback", () => {
  const html = `<div data-embed-config='{"type":"plugin","plugin":"example/login","component":"button"}'>known fallback</div><div data-embed-config='{"type":"plugin","plugin":"unknown/login","component":"button"}'>unknown fallback</div>`;
  const rendered = renderHtmlPageBody({ html, resolved: undefined, renderWidgetIr: () => "wrong", postAuthorForHeader: () => "" });
  expect(rendered).toContain("known fallback");
  expect(rendered).toContain("unknown fallback");
  const stamped = renderHtmlPageBody({ html: `<div data-embed-config='{"type":"plugin","plugin":"example/login","component":"button"}'>fallback</div>`, resolved: new Map([["plugin", new Map([["plugin:1", { componentId: "plugin-export", props: { html: "<b>trusted</b>", plugin: "example/login", component: "button", version: 1, consent: "necessary" } }]])]]), renderWidgetIr: () => "wrong", postAuthorForHeader: () => "" });
  expect(stamped).toContain('data-plugin="example/login"');
  expect(stamped).toContain("<b>trusted</b>");
});

it("keeps forwarded media attributes and controls local to each occurrence of the same asset", () => {
  const ir: WidgetRenderIR = { componentId: "media-image", props: { assetId: "asset", controls: true } };
  const html = `<div class="tile" preload="none" controls="false" data-embed-config='{"type":"media","id":"asset"}'></div><div class="preview" preload="metadata" data-embed-config='{"type":"media","id":"asset"}'></div>`;
  const renderWidgetIr = vi.fn<Parameters<typeof renderHtmlPageBody>[0]["renderWidgetIr"]>(({ ir }) =>
    ir.props.controls ? "<video controls></video>" : "<video></video>");
  expect(renderHtmlPageBody({ html, resolved: new Map([["media", new Map([["asset", ir]])]]),
    renderWidgetIr, postAuthorForHeader: () => "" })).toBe(
    '<div class="tile"><video></video></div><div class="preview"><video controls></video></div>',
  );
  // Each occurrence gets its own IR; replacement order (last marker first) is not part of the contract.
  expect(renderWidgetIr).toHaveBeenCalledTimes(2);
  expect(renderWidgetIr.mock.calls).toEqual(expect.arrayContaining([
    [{ ir: { componentId: "media-image", props: { assetId: "asset", controls: false, markerAttributes: [{ name: "preload", value: "none" }] } } }],
    [{ ir: { componentId: "media-image", props: { assetId: "asset", controls: true, markerAttributes: [{ name: "preload", value: "metadata" }] } } }],
  ]));
  expect(ir.props).toEqual({ assetId: "asset", controls: true });
});

it("projects only the presented post's cover and leaves other embedded posts unchanged", () => {
  const cover = { type: "image", attrs: { assetId: "cover", transformName: "public" } };
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "Body" }] };
  const bodyJson = { type: "doc", content: [cover, paragraph] };
  const post: PublicPostRecord = { id: "p", workspaceId: "w", title: "Post", slug: "post", kind: "post", bodyFormat: "doc", bodyHtml: null, bodyJson, status: "published", updatedAt: "2026-01-02T00:00:00Z", version: 1 };
  const ir: WidgetRenderIR = { componentId: "post-content", props: { title: "Post", bodyJson, mediaTransformVersions: { public: 1 }, mediaAssetMetadata: { cover: { width: 40, height: 30, contentType: "image/jpeg" } } } };
  const renderWidgetIr = vi.fn<Parameters<typeof renderHtmlPageBody>[0]["renderWidgetIr"]>(({ ir }) => JSON.stringify(ir.props.bodyJson));
  const html = `<div data-embed-config='{"type":"content","id":"p"}'></div><div data-embed-config='{"type":"post","id":"other"}'></div>`;
  const result = renderHtmlPageBody({ html, resolved: new Map([["content", new Map([["p", ir]])], ["post", new Map([["other", ir]])]]), renderWidgetIr, postAuthorForHeader: () => "" }, { postPresentation: post });
  expect(result).toBe(`<div>${JSON.stringify({ type: "doc", content: [paragraph] })}</div><div>${JSON.stringify(bodyJson)}</div>`);
  expect(ir.props.bodyJson).toEqual(bodyJson);
  const missing = { ...ir, props: { ...ir.props, mediaAssetMetadata: {} } };
  expect(renderHtmlPageBody({ html: `<div data-embed-config='{"type":"content","id":"p"}'></div>`, resolved: new Map([["content", new Map([["p", missing]])]]), renderWidgetIr, postAuthorForHeader: () => "" }, { postPresentation: post })).toBe(`<div>${JSON.stringify(bodyJson)}</div>`);
});

it("selects HTML mode for an authored form occurrence without changing the shared form IR", () => {
  const ir: WidgetRenderIR = { componentId: "contact-form", props: { slug: "contact" } };
  const html = `<div data-embed-config='{"type":"form","id":"contact","mode":"html"}'></div>`;
  const renderWidgetIr = vi.fn<Parameters<typeof renderHtmlPageBody>[0]["renderWidgetIr"]>(() => "<form>Custom form</form>");
  expect(renderHtmlPageBody({ html, resolved: new Map([["form", new Map([["contact", ir]])]]), renderWidgetIr, postAuthorForHeader: () => "" })).toBe("<form>Custom form</form>");
  expect(renderWidgetIr.mock.calls).toEqual([[{ ir: { componentId: "contact-form", props: { slug: "contact", mode: "html" } } }]]);
  expect(ir.props).toEqual({ slug: "contact" });
});
