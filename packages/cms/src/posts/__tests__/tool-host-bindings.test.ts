import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import { indexCatalogById, type ToolExecutionContext } from "@jini-ai/core";
import { executeCommand, InMemoryChangeSetRepo } from "../../core/commands/index.js";
import { copyBodyJsonWithFreshEmbedPlacements } from "../../widgets/duplicate-embeds.js";
import { createPostAgentToolCatalog } from "../agent-tools.js";
import type { PostToolHost, PostToolRuntimeDeps } from "../post-tool-deps.js";
import { createPostFeaturedImageRefusals, postDerivedRisk } from "../post-tool-policy.js";
import { bindPostTools } from "../tool-registrations.js";
import { postClock, postRepo, recordingPostOutbox, WORKSPACE } from "./post-coverage.fixture.js";

function hostPorts(): PostToolHost {
  const catalog = createPostAgentToolCatalog({ editGuidance: "Edit by id", featuredImageSchema: { description: "Asset" },
    postIdSchema: { type: "string" }, tiptapDocSchema: { description: "Document" },
    copy: { contentPostRead: "read_post", navigate: "navigate", menuRead: "read_menu", updateMenuTree: "write_menu",
      fetchPublishedPage: "fetch_page", postPreview: "preview_post", trashRestoreItem: "restore_item" } });
  return {
    catalog: indexCatalogById({ catalog }), reservedSegments: new Set(), postPublicPath: ({ slug }) => `/${slug}`,
    isDeepStrictEqual, copyBodyJsonWithFreshEmbedPlacements, executeCommand,
    contentPostReadToolId: "read_post", contentReadPermission: "articles.read", contentWritePermission: "articles.write",
    assistantActorPluginId: "editor-agent", processOutbox: async () => {}, withPluginHookRefusals: ({ handlers }) => handlers,
    headerNavigationView: () => ({}), readPostTemplateOptions: async () => [], findMediaByIdOrSlug: async () => null,
    featuredImageRefusals: createPostFeaturedImageRefusals({ mediaAssetReadToolId: "read_asset" }),
    postToolViewDeps: ({ routeDeps }) => ({ workspaceId: routeDeps.workspaceId, entryPublicPath: () => null,
      runtimeMode: () => "local", publishedWhere: { live: "Live", local: "Local" } }),
  };
}

function runtimePorts(): PostToolRuntimeDeps {
  return {
    workspaceId: WORKSPACE, authorize: vi.fn(async () => ({ allowed: true, reason: "grant" })),
    postRepo: postRepo(), clock: postClock, idGen: { newId: () => "post" }, changeSets: new InMemoryChangeSetRepo(),
    outbox: recordingPostOutbox().outbox,
    bus: { publish: async () => {}, publishBatch: async () => {}, subscribe: async () => async () => {}, subscribeAll: async () => async () => {} },
    postSearch: { search: async () => [] }, pluginBeforeSaveHook: async () => ({}), slugChangeCapture: () => undefined,
    removePost: async () => ({ ok: false, reason: "not-found" }), forgetRemovedPost: async () => {},
  };
}

it("direct and contributed post tools retain the host gate when given a larger runtime bag", async () => {
  const host = hostPorts();
  const deps = { ...runtimePorts(), contentReadPermission: "spoofed.read" };
  const list = vi.spyOn(deps.postRepo, "list");
  const binding = bindPostTools({ host });
  const contributor = binding.contributePostTools();
  const surfaces = { surfaceExchanges: {} as never };
  const context: ToolExecutionContext = { executionId: "e", run: { id: "r" }, principal: { id: "human" },
    signal: new AbortController().signal, input: {} };
  for (const tools of [binding.buildPostRegistrations(deps, surfaces), contributor.build(deps, surfaces)]) {
    const tool = tools.find(({ descriptor }) => descriptor.id === "content_post_list")!;
    await expect(tool.handler(context)).resolves.toEqual({ posts: [], total: 0, hasMore: false });
  }
  expect(contributor.domain).toBe("post");
  expect(contributor.risk).toBe(postDerivedRisk);
  expect(list.mock.calls).toEqual([[{ workspaceId: WORKSPACE }], [{ workspaceId: WORKSPACE }]]);
  expect(deps.authorize).toHaveBeenCalledTimes(2);
  expect(deps.authorize).toHaveBeenLastCalledWith({ principalId: "human", permission: "articles.read", workspaceId: WORKSPACE, entityType: "post" });
});
