import { expect, it, vi } from "vitest";
import { renderHtmlPageBody } from "../page-body.js";
import type { WidgetRenderIR } from "../../../../../widgets/index.js";
import type { PublicPostRecord as PostRecord } from "../../../../../posts/post.js";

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
  expect(stamped).not.toContain("fallback");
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

it("selects HTML mode per form occurrence without mutating the shared form IR", () => {
  const ir: WidgetRenderIR = { componentId: "contact-form", props: { slug: "contact", mode: "builder" } };
  const html = `<div data-embed-config='{"type":"form","id":"contact","mode":"html"}'></div><div data-embed-config='{"type":"form","id":"contact"}'></div>`;
  expect(renderHtmlPageBody({ html, resolved: new Map([["form", new Map([["contact", ir]])]]),
    renderWidgetIr: ({ ir }) => `<form>${String(ir.props.mode)}</form>`, postAuthorForHeader: () => "" })).toBe(
    "<form>html</form><form>builder</form>",
  );
  expect(ir.props).toEqual({ slug: "contact", mode: "builder" });
});

function projectionFixture(_required: Record<string, never>) {
  const missingImage = { type: "image", attrs: { assetId: "missing", transformName: "public" } };
  const coverImage = { type: "image", attrs: { assetId: "cover", transformName: "public" } };
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "Body" }] };
  const bodyJson = { type: "doc", content: [missingImage, coverImage, paragraph, coverImage] };
  const post: PostRecord = { id: "post-7", workspaceId: "ws", title: "Title", slug: "story", kind: "post", bodyFormat: "doc",
    bodyHtml: null, bodyJson, status: "published", updatedAt: "2026-04-02T00:00:00Z", version: 1 };
  const ir: WidgetRenderIR = { componentId: "post-content", props: { bodyJson, title: "Title", mediaTransformVersions: { public: 3 },
    mediaAssetMetadata: { cover: { width: 640, height: 480, contentType: "image/png" } } } };
  return { ir, post, bodyJson, missingImage, coverImage, paragraph };
}

it.each([
  { type: "content", key: "post-7", address: '"id":"post-7"' },
  { type: "post", key: "story", address: '"slug":"story"' },
])("projects only the current post cover for a $type marker addressed by $key", ({ type, key, address }) => {
  const f = projectionFixture({});
  const renderWidgetIr = vi.fn<Parameters<typeof renderHtmlPageBody>[0]["renderWidgetIr"]>(() => "<article>Projected</article>");
  expect(renderHtmlPageBody({ html: `<div data-embed-config='{"type":"${type}",${address}}'></div>`,
    resolved: new Map([[type, new Map([[key, f.ir]])]]), renderWidgetIr, postAuthorForHeader: () => "" },
  { postPresentation: f.post })).toBe("<div><article>Projected</article></div>");
  expect(renderWidgetIr.mock.calls).toEqual([[{ ir: { ...f.ir, props: { ...f.ir.props,
    bodyJson: { type: "doc", content: [f.missingImage, f.paragraph, f.coverImage] }, ...(type === "content" ? { header: true } : {}),
  } } }]]);
  expect(f.ir.props.bodyJson).toEqual(f.bodyJson);
  expect(f.post.bodyJson).toEqual({ type: "doc", content: [f.missingImage, f.coverImage, f.paragraph, f.coverImage] });
});

it.each([
  { name: "another entity", type: "content", id: "other", componentId: "post-content" },
  { name: "a widget", type: "widget", id: "post-7", componentId: "post-content" },
  { name: "an unrelated renderer", type: "content", id: "post-7", componentId: "text" },
])("keeps stored body data when presenting $name", ({ type, id, componentId }) => {
  const f = projectionFixture({});
  const ir = { ...f.ir, componentId };
  const renderWidgetIr = vi.fn<Parameters<typeof renderHtmlPageBody>[0]["renderWidgetIr"]>(() => "<b>Stored</b>");
  expect(renderHtmlPageBody({ html: `<div data-embed-config='{"type":"${type}","id":"${id}"}'></div>`,
    resolved: new Map([[type, new Map([[id, ir]])]]), renderWidgetIr, postAuthorForHeader: () => "" }, { postPresentation: f.post })).toBe(
    type === "widget" ? "<b>Stored</b>" : "<div><b>Stored</b></div>",
  );
  expect(renderWidgetIr.mock.calls).toEqual([[{ ir: { ...ir, props: { ...ir.props,
    ...(type === "content" && componentId === "post-content" ? { header: true } : {}),
  } } }]]);
});

it("gives an owned marker without an address the public placeholder", () => {
  const renderWidgetIr = vi.fn<Parameters<typeof renderHtmlPageBody>[0]["renderWidgetIr"]>(() => "<b>Unavailable</b>");
  expect(renderHtmlPageBody({ html: `<div data-embed-config='{"type":"taxonomy"}'></div>`, resolved: new Map(), renderWidgetIr,
    postAuthorForHeader: () => "" })).toBe("<b>Unavailable</b>");
  expect(renderWidgetIr.mock.calls).toEqual([[{ ir: { componentId: "widget-placeholder", props: {} } }]]);
});
