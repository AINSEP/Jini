import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { createMediaAccessEvidence } from "../../media/site/access-evidence.js";
import type { PostRecord } from "../post.js";
import { bindPostPreviewTools, createPostPreviewAgentToolCatalog } from "../preview-tool.js";
import { bindInMemoryPostRepo } from "../repo.memory.js";

test("BUG J-B34: previews a draft addressed by its slug", async () => {
  const now = "2026-11-25T00:00:00.000Z";
  const row: PostRecord = { id: "post-a", workspaceId: "site", title: "Draft", slug: "my-draft", kind: "post", status: "draft",
    bodyJson: { type: "doc", content: [] }, bodyFormat: "doc", bodyHtml: null, updatedAt: now, version: 1 };
  const InMemoryPostRepo = bindInMemoryPostRepo({ nowIso: () => now, newId: () => "revision",
    hashJsonText: text => createHash("sha256").update(text).digest("hex"), createEvidence: createMediaAccessEvidence });
  const binding = bindPostPreviewTools({
    catalog: createPostPreviewAgentToolCatalog({ fetchPublishedPageToolId: "local_page", fetchLiveUrlToolId: "live_page" }),
    readPageBodyOptions: () => ({}), shapePageBody: ({ body }) => ({ body, bodyBytes: body.length, truncated: false }),
    readPostTemplateOptions: async () => ["basic"], readPermission: "content.read", contentPostReadToolId: "content_read.content_post",
  });
  const [tool] = binding.buildPostPreviewRegistrations({
    deps: { workspaceId: "site", authorize: async () => ({ allowed: true, reason: "grant" }),
      postRepo: new InMemoryPostRepo({}, { initialRows: [row] }) },
    renderer: { renderPostPreview: async ({ input }) => ({ html: `<p>${input.post.title}</p>`, templateChoice: null }) },
  });
  const ctx: ToolExecutionContext = { executionId: "exec", run: { id: "run" }, principal: { id: "owner" },
    signal: new AbortController().signal, input: { id: "my-draft" } };

  await expect(tool!.handler(ctx)).resolves.toEqual({
    postId: "post-a", title: "Draft", status: "draft", templateChoice: null, availableTemplates: ["basic"],
    body: "<p>Draft</p>", bodyBytes: 12, truncated: false,
  });
});
