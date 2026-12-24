import { describe, expect, it } from "vitest";

import { renderAuthorizedTemplatePreview, templatePreviewGetRoute, templatePreviewPostRoute, type TemplatePreviewRouteDeps } from "../template-preview.js";

/** @file The template-preview raw specs: the `content.read` gate, the tri-state template choice, the pending body shapes and the text/plain answers. */

const PATH = "/api/admin/v1/workspaces/:workspaceId/posts/:postId/template-preview";
type Rendered = { post: unknown; templateChoice: string | null; bodyJson: unknown; bodyHtml: string | undefined };

function makeDeps(overrides: Partial<TemplatePreviewRouteDeps<{ id: string }>> = {}) {
  const log = { lookups: [] as unknown[], renders: [] as Rendered[] };
  const deps: TemplatePreviewRouteDeps<{ id: string }> = {
    workspaceId: "ws1",
    getPost: async (required) => { log.lookups.push(required); return { post: { id: "p1" } }; },
    renderPreview: async (required) => { log.renders.push(required); return { html: "<p>preview</p>" }; },
    renderFailure: ({ error }) => (error instanceof RangeError ? { status: 422, message: "template is broken" } : undefined),
    isNotFound: ({ error }) => error instanceof ReferenceError,
    ...overrides,
  };
  return { deps, log };
}

async function call({ deps, query = {}, body, denied = false }: { deps: TemplatePreviewRouteDeps<{ id: string }>; query?: Record<string, unknown>; body?: unknown; denied?: boolean }) {
  const permissions: unknown[] = [];
  const authorize = async (args: unknown) => { permissions.push(args); if (denied) throw new Error("denied"); };
  const raw = { params: { workspaceId: "ws1", postId: "p1" }, query, body, readBody: async () => { throw new Error("unused"); } };
  const outcome = await templatePreviewPostRoute.handle({ raw: raw as never, deps, context: undefined, authorize }, { signal: new AbortController().signal }).then((response) => ({ response }), (error: unknown) => ({ error }));
  return { outcome, permissions };
}

describe("template-preview specs", () => {
  it("pins GET and POST on one path, buffered, sharing one handler", () => {
    expect([templatePreviewGetRoute.method, templatePreviewPostRoute.method]).toEqual(["get", "post"]);
    expect([templatePreviewGetRoute.path, templatePreviewPostRoute.path]).toEqual([PATH, PATH]);
    expect(templatePreviewGetRoute.handle).toBe(templatePreviewPostRoute.handle);
    expect([templatePreviewGetRoute.bufferedReply, templatePreviewPostRoute.bufferedReply]).toEqual([true, true]);
  });

  it("authorizes content.read before reading the post, and a denial reads nothing", async () => {
    const { deps, log } = makeDeps();
    const ok = await call({ deps });
    expect(ok.permissions).toEqual([{ permission: "content.read" }]);
    expect(log.lookups).toEqual([{ workspaceId: "ws1", idOrSlug: "p1" }]);
    const { deps: other, log: otherLog } = makeDeps();
    const refused = await call({ deps: other, denied: true });
    expect(refused.outcome).toHaveProperty("error");
    expect(otherLog.lookups).toEqual([]);
  });

  it("answers the never-cached, sandboxed html", async () => {
    const { deps } = makeDeps();
    const { outcome } = await call({ deps });
    const response = (outcome as { response: Response }).response;
    expect([response.status, response.headers.get("content-type"), response.headers.get("cache-control"), response.headers.get("content-security-policy"), await response.text()])
      .toEqual([200, "text/html; charset=utf-8", "no-store", "sandbox allow-scripts allow-forms allow-popups", "<p>preview</p>"]);
  });

  it.each([
    ["absent", {}, null],
    ["empty (the explicit no-template opt-out)", { templateChoice: "" }, ""],
    ["a filename", { templateChoice: "wide.html" }, "wide.html"],
  ])("reads the template choice tri-state: %s", async (_name, query, expected) => {
    const { deps, log } = makeDeps();
    await call({ deps, query });
    expect(log.renders[0]?.templateChoice).toBe(expected);
  });

  it.each([
    ["a parsed object", { bodyJson: { type: "doc" }, bodyHtml: "<b>x</b>" }, { type: "doc" }, "<b>x</b>"],
    ["a JSON-stringified form field", { bodyJson: "{\"type\":\"doc\"}" }, { type: "doc" }, undefined],
    ["an unparseable string", { bodyJson: "{nope", bodyHtml: 7 }, undefined, undefined],
    ["an array", { bodyJson: [1] }, undefined, undefined],
    ["a stringified array", { bodyJson: "[1]" }, undefined, undefined],
    ["a non-object body", "text", undefined, undefined],
    ["no body", undefined, undefined, undefined],
  ])("extracts the pending body from %s", async (_name, body, bodyJson, bodyHtml) => {
    const { deps, log } = makeDeps();
    await call({ deps, body });
    expect([log.renders[0]?.bodyJson, log.renders[0]?.bodyHtml]).toEqual([bodyJson, bodyHtml]);
  });

  it("normalizes pending byline and cover values for preview only", async () => {
    const saved = { id: "p1", author: "Old credit", showAuthor: true, featuredMediaId: "old-image" };
    const { deps, log } = makeDeps({ getPost: async () => ({ post: saved }) });
    await call({ deps, body: { author: "  New credit  ", showAuthor: "false", featuredMediaId: " new-image " } });
    expect(log.renders[0]?.post).toEqual({ id: "p1", author: "New credit", showAuthor: false, featuredMediaId: "new-image" });
    await call({ deps, body: { author: null, featuredMediaId: null } });
    expect(log.renders[1]?.post).toEqual({ id: "p1", author: null, showAuthor: true, featuredMediaId: null });
    expect(saved).toEqual({ id: "p1", author: "Old credit", showAuthor: true, featuredMediaId: "old-image" });
  });

  it("isolates the saved post from a renderer during a body-only preview", async () => {
    const saved = {
      id: "p1", author: "Original byline",
      bodyJson: { content: [{ text: "Saved text" }] },
      extensions: { presentation: { label: "Saved label" } },
    };
    const { deps } = makeDeps();
    const result = await renderAuthorizedTemplatePreview({
      deps: { ...deps, getPost: async () => ({ post: saved }), renderPreview: async ({ post }) => {
        post.author = "Preview byline";
        post.bodyJson.content[0]!.text = "Preview text";
        post.extensions.presentation.label = "Preview label";
        return { html: "<p>preview</p>" };
      } },
      postId: "p1", rawTemplateChoice: undefined, body: { bodyHtml: "<p>draft</p>" },
    });
    expect(result.html).toBe("<p>preview</p>");
    expect(saved.author).toBe("Original byline");
    expect(saved.bodyJson).toEqual({ content: [{ text: "Saved text" }] });
    expect(saved.extensions).toEqual({ presentation: { label: "Saved label" } });
  });

  it.each([
    [{ author: "x".repeat(201) }, "author must be at most 200 characters"],
    [{ featuredMediaId: "  " }, "featuredMediaId must be a media asset id (1-200 characters) or null"],
    [{ showAuthor: ["true"] }, "showAuthor must be a boolean"],
  ])("returns the write-side refusal for invalid pending fields", async (body, message) => {
    const { deps, log } = makeDeps();
    const { outcome } = await call({ deps, body });
    if (!("response" in outcome)) throw outcome.error;
    expect([outcome.response.status, await outcome.response.text()]).toEqual([400, message]);
    expect(log.renders).toEqual([]);
  });

  it("maps the host's render failure and not-found to text/plain, and rethrows anything else", async () => {
    const text = async (error: Error) => {
      const { deps } = makeDeps({ renderPreview: async () => { throw error; } });
      const { outcome } = await call({ deps });
      if ("error" in outcome) return outcome.error;
      return [outcome.response.status, outcome.response.headers.get("content-type"), await outcome.response.text()];
    };
    expect(await text(new RangeError("x"))).toEqual([422, "text/plain; charset=utf-8", "template is broken"]);
    expect(await text(new ReferenceError("post gone"))).toEqual([404, "text/plain; charset=utf-8", "post gone"]);
    const boom = new Error("boom");
    expect(await text(boom)).toBe(boom);
  });

  it("shares one draft render with the embed inspection: same lookup, tri-state and pending body, no auth, errors thrown unchanged", async () => {
    const { deps, log } = makeDeps();
    const out = await renderAuthorizedTemplatePreview({ deps, postId: "about", rawTemplateChoice: "", body: { bodyHtml: "<p>draft</p>", bodyJson: "{not json" } });
    expect(out).toEqual({ html: "<p>preview</p>" });
    expect(log.lookups).toEqual([{ workspaceId: "ws1", idOrSlug: "about" }]);
    expect(log.renders).toEqual([{ post: { id: "p1" }, templateChoice: "", bodyJson: undefined, bodyHtml: "<p>draft</p>" }]);
    await renderAuthorizedTemplatePreview({ deps, postId: "p1", rawTemplateChoice: undefined, body: undefined });
    expect(log.renders[1]).toEqual({ post: { id: "p1" }, templateChoice: null, bodyJson: undefined, bodyHtml: undefined });
    const gone = new ReferenceError("post gone");
    const failing = makeDeps({ getPost: async () => { throw gone; } });
    await expect(renderAuthorizedTemplatePreview({ deps: failing.deps, postId: "p1", rawTemplateChoice: undefined, body: undefined })).rejects.toBe(gone);
  });
});

it("an omitted route identifier is forwarded to the lookup as empty, not the string undefined", async () => {
  const { deps, log } = makeDeps({ getPost: async (required) => {
    if (required.idOrSlug !== "") throw new Error("unexpected non-empty id");
    throw new ReferenceError("No post was selected");
  } });
  const response = await templatePreviewGetRoute.handle({
    raw: { params: { workspaceId: "ws1" }, query: {}, body: undefined, readBody: async () => { throw new Error("must not read body"); } },
    deps, context: undefined, authorize: async () => {},
  }, { signal: new AbortController().signal });
  expect([response.status, await response.text()]).toEqual([404, "No post was selected"]);
  expect(log.renders).toEqual([]);
});

it("renders an unsaved byline and featured image over the saved row", async () => {
  const { deps, log } = makeDeps();
  await renderAuthorizedTemplatePreview({
    deps, postId: "p1", rawTemplateChoice: undefined,
    body: { author: "Sam Example", showAuthor: "true", featuredMediaId: "" },
  });
  expect(log.renders[0]?.post).toEqual({ id: "p1", author: "Sam Example", showAuthor: true, featuredMediaId: null });
});

it("passes the preview signal to the lookup and stops before rendering if the read is cancelled", async () => {
  const controller = new AbortController();
  const reason = new Error("preview closed");
  const { deps, log } = makeDeps({ getPost: async (_input, options) => {
    expect(options?.signal).toBe(controller.signal);
    controller.abort(reason);
    return { post: { id: "p1" } };
  } });
  await expect(renderAuthorizedTemplatePreview({ deps, postId: "p1", rawTemplateChoice: undefined, body: undefined },
    { signal: controller.signal })).rejects.toBe(reason);
  expect(log.renders).toEqual([]);
});
