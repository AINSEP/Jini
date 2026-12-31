/** Pure preview contracts moved from the CMS host; host rendering and theme tests stay with the host. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { expectCommandConformance } from "../../__tests__/command-conformance.js";
import { bindPostPreviewTools, createPostPreviewAgentToolCatalog, postPreviewDerivedRisk } from "../preview-tool.js";
import { bindInMemoryPostRepo } from "../repo.memory.js";
import type { PostRecord } from "../post.js";
import { createMediaAccessEvidence } from "../../media/site/access-evidence.js";

const barePost: PostRecord = {
  id: "draft-1", workspaceId: "w", title: "Draft title", slug: "draft-slug", kind: "post", status: "draft",
  bodyJson: { type: "doc", content: [] }, bodyFormat: "doc", bodyHtml: null,
  updatedAt: "2026-10-01T00:00:00.000Z", version: 1,
};
const InMemoryPostRepo = bindInMemoryPostRepo({
  nowIso: () => barePost.updatedAt, newId: () => "revision", hashJsonText: text => text,
  createEvidence: createMediaAccessEvidence,
});
const postPreviewAgentToolCatalog = createPostPreviewAgentToolCatalog({
  fetchPublishedPageToolId: "page.local", fetchLiveUrlToolId: "page.live",
});
const { buildPostPreviewRegistrations, contributePostPreviewTools } = bindPostPreviewTools({
  catalog: postPreviewAgentToolCatalog, readPermission: "content.read", contentPostReadToolId: "content_read.content_post",
  readPageBodyOptions: () => ({}),
  shapePageBody: ({ body }) => ({ body, bodyBytes: body.length, truncated: false }),
  readPostTemplateOptions: async () => [],
});
const renderPostPreview = async () => ({ html: "", templateChoice: null });
function bareDeps(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
  return { deps: { workspaceId: "w", authorize: async () => ({ allowed: true, reason: "test" }),
    postRepo: new InMemoryPostRepo({}, { initialRows: [barePost] }) } };
}
function context(input: unknown): ToolExecutionContext {
  return { executionId: "execution", run: { id: "run" }, principal: { id: "p" }, input,
    signal: new AbortController().signal };
}

test("permission denied prevents lookup and rendering", async () => {
  let calls = 0;
  const registration = buildPostPreviewRegistrations({ deps: { workspaceId: 'w', authorize: async () => ({ allowed: false, reason: 'denied' }), postRepo: { findById: async () => { calls++; return barePost; }, findBySlug: async () => { calls++; return barePost; } } } as never, renderer: { renderPostPreview: async () => { calls++; return { html: '', templateChoice: '' }; } } })[0]!;
  await assert.rejects(registration.handler(context({ postId: 'draft-1' })), { message: "principal 'p' is not authorized for 'content.read' (denied)" }); assert.equal(calls, 0);
});

test("L156 preview rejects every malformed override before authorization and keeps omitted keys absent", async () => {
  const { deps } = bareDeps();
  let reads = 0;
  const registration = buildPostPreviewRegistrations({ deps: { ...deps, authorize: async () => {
    reads++; return { allowed: true, reason: "test" };
  } }, renderer: { renderPostPreview: async ({ input }) => {
    assert.deepEqual(Object.keys(input), ["post"]);
    return { html: "", templateChoice: null };
  } } })[0]!;
  for (const bodyJson of [null, [], "text", 0, false]) {
    await assert.rejects(registration.handler(context({ id: "draft-1", bodyJson })),
      { message: "content_post_preview: bodyJson must be a JSON object." });
  }
  for (const key of ["bodyHtml", "templateChoice"]) {
    await assert.rejects(registration.handler(context({ id: "draft-1", [key]: null })),
      { message: `content_post_preview: ${key} must be a string.` });
  }
  assert.equal(reads, 0);
  await registration.handler(context({ id: "draft-1" }));
  assert.equal(reads, 1);
});

test("a repository failure other than not-found propagates unchanged rather than being reworded as a missing post", async () => {
  const outage = new Error("post store unavailable");
  const registration = buildPostPreviewRegistrations({ deps: { workspaceId: 'w', authorize: async () => ({ allowed: true, reason: 'matched' }), postRepo: { findById: async () => { throw outage; }, findBySlug: async () => { throw outage; } } } as never, renderer: { renderPostPreview } })[0]!;
  await assert.rejects(registration.handler(context({ postId: 'draft-1' })), (error: unknown) => error === outage);
});

test("the preview contributor builds the same read-only preview tool with the renderer it was given", async () => {
  const { deps } = bareDeps();
  let rendered = 0;
  const contributor = contributePostPreviewTools({ renderPostPreview: async () => { rendered++; return { html: '<p>From contributor</p>', templateChoice: '' }; } });
  assert.equal(contributor.domain, 'post-preview'); assert.equal(contributor.risk, postPreviewDerivedRisk);
  const [registration] = contributor.build(deps, {});
  assert.equal(registration!.descriptor.id, 'content_post_preview');
  expectCommandConformance([registration!]);
  const result = await registration!.handler(context({ postId: 'draft-1' })) as { body: string };
  assert.equal(result.body, '<p>From contributor</p>'); assert.equal(rendered, 1);
});

test("W10 draft preview is by entry ID and public screenshots only show the served address", () => {
  const definition = postPreviewAgentToolCatalog.find(({ name }) => name === "content_post_preview");
  assert.ok(definition);
  const { description } = definition;
  assert.match(description, /Preview a draft by entry ID/, "draft checks use their entry ID");
  assert.match(description, /A public-route screenshot checks only the page served at that address/, "public screenshots never certify an unsaved draft");
  assert.doesNotMatch(description, /exactly as it would look once published/, "preview does not promise public parity");
});
