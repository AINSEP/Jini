import { requireInputRecord, requireString, ToolInputError, type ToolRegistration, type ToolExecutionContext } from "@jini-ai/core";
import { parseExpectedVersion } from "./expected-version.js";
import type { PostToolDeps } from "./post-tool-deps.js";
import type { PostRecord } from "./post.js";
import { listPostVersions, readPostVersion, restorePostVersion, comparePostVersions } from "./post-update.js";
import { assistantPostAttribution, postCommandDeps, restorePostToolWrite } from "./post-tool-policy.js";
import { loadUpdateTarget, updateInverse } from "./post-tool-update.js";

async function restore(routeDeps: PostToolDeps, ctx: ToolExecutionContext, id: string, revisionId: string, expectedVersion: number) {
  let priorPost: PostRecord;
  const attribution = assistantPostAttribution({ principalId: ctx.principal.id });
  const { workspaceId, clock, outbox, postRepo: repo, reservedSegments, postPublicPath, isDeepStrictEqual } = routeDeps;
  const { result } = await routeDeps.executeCommand<{ post: PostRecord }>({
    deps: postCommandDeps(routeDeps),
    command: { workspaceId, actor: attribution.actor, permission: routeDeps.contentWritePermission, summary: "Restore a content version" },
    mutation: {
      entityType: "post", entityId: id, operation: "update",
      captureInverse: async () => {
        priorPost = await loadUpdateTarget({ routeDeps, id, kind: undefined });
        return { ...updateInverse({ existing: priorPost, templateChoice: undefined }), bodyHtml: priorPost.bodyHtml, ext: priorPost.ext ?? {} };
      },
      execute: () => restorePostVersion({
        deps: { repo, clock, outbox, reservedSegments, postPublicPath, isDeepStrictEqual, beforeSaveHook: routeDeps.pluginBeforeSaveHook,
          monitoring: routeDeps.monitoring, maxTitleLength: routeDeps.maxTitleLength },
        input: { workspaceId, id, revisionId, expectedVersion, ...attribution, delegatedById: ctx.principal.id, delegatedByWorkspaceId: workspaceId, analyticsSource: "assistant" },
      }),
      captureEntityVersion: ({ result }) => result.post.version,
      rollback: () => restorePostToolWrite({ routeDeps, ctx, priorPost }),
    },
  });
  await routeDeps.processOutbox({ clock, outbox, bus: routeDeps.bus });
  return { id, version: result.post.version, restoredFrom: revisionId };
}

const integer = { type: "integer", minimum: 1 };
const string = { type: "string", minLength: 1 };
const definitions = [
  { action: "list", description: "List saved versions newest first. Pass nextBefore as before for the next page.",
    fields: { limit: integer, before: integer }, required: [] },
  { action: "read", description: "Read one saved content version and optionally compare it to another version.",
    fields: { revisionId: string, compareWith: string }, required: ["revisionId"] },
  { action: "restore", description: "Restore a saved document as a new version. Keep the current URL, publication state and date.",
    fields: { revisionId: string, expectedVersion: integer }, required: ["revisionId", "expectedVersion"] },
] as const;

/** Install with the site's existing post command ports. History requires both grants even for reads. */
export function buildPostVersionTools(deps: PostToolDeps): ToolRegistration[] {
  return definitions.map(({ action, fields, description, required }) => ({
    descriptor: {
      id: "content_post_version_" + action, description, readOnly: action !== "restore",
      sideEffects: action === "restore" ? "mutates-durable-state" : "none",
      inputSchema: { type: "object", additionalProperties: false, required: ["postId", ...required], properties: { postId: string, ...fields } },
    },
    policy: { authorize: async ({ principal, input }) => {
      const entityId = requireString({ input: requireInputRecord({ input }), key: "postId" });
      for (const permission of [deps.contentReadPermission, deps.contentWritePermission]) {
        const decision = await deps.authorize({ workspaceId: deps.workspaceId, principalId: principal.id, permission, entityType: "post", entityId });
        if (!decision.allowed) return "deny";
      }
      return "allow";
    } },
    handler: async ctx => {
      ctx.signal.throwIfAborted();
      const input = requireInputRecord({ input: ctx.input });
      const postId = requireString({ input, key: "postId" });
      const scope = { workspaceId: deps.workspaceId, repo: deps.postRepo, postId };
      if (action === "list") return listPostVersions({ ...scope, before: input.before as number | undefined, limit: input.limit as number | undefined });
      const revisionId = requireString({ input, key: "revisionId" });
      if (action === "restore") {
        const expected = parseExpectedVersion({ raw: input.expectedVersion });
        if (!expected) throw new ToolInputError({ message: "A saved version is required" });
        return restore(deps, ctx, postId, revisionId, expected);
      }
      const result = await readPostVersion({ ...scope, revisionId });
      if (!input.compareWith) return result;
      const other = await readPostVersion({ ...scope, revisionId: requireString({ input, key: "compareWith" }) });
      return { ...result, differences: comparePostVersions({ left: other.revision, right: result.revision }) };
    },
  }));
}
