import { withoutUndefined } from "@jini-ai/core/records";
import { updatePost } from "./post-update.js";

import { AGENT_TOOL_PRINCIPAL_KIND, requireInputRecord, requireString, withSchemaOnRejection, type ToolHandler } from "@jini-ai/core";
import { type JsonObject } from "@jini-ai/core/primitives";

import { type PostStatus } from "@jini-ai/cms/core";

import { type PostRecord } from "@jini-ai/cms/posts/post";
import { parseExpectedVersion } from "@jini-ai/cms/posts/expected-version";

import { assistantPostAttribution, postCommandDeps, restorePostToolWrite } from "./post-tool-policy.js";
import { isPostShapeRejection } from "@jini-ai/cms/posts/post-tool-errors";
import { requirePostKind, resolveFeaturedImageInput } from "./post-tool-input.js";
import { toPostWriteResultView } from "@jini-ai/cms/posts/post-tool-views";

import { parseUpdatePatch, assertPatchNotEmpty, loadUpdateTarget, assertTemplateAvailable, mergeUpdatePatch, isPartialPatch, assertHtmlBodyUnchanged, updateInverse } from "./post-tool-update.js";
import type { PostToolDeps } from "./post-tool-deps.js";

function executePostToolUpdate({ routeDeps, ctx, id, merged, patch, featuredMediaId, basisVersion }: {
  routeDeps: PostToolDeps; ctx: Parameters<ToolHandler>[0]; id: string; merged: { title: string; slug: string; bodyJson: JsonObject; status: PostStatus };
  patch: ReturnType<typeof parseUpdatePatch>; featuredMediaId: Awaited<ReturnType<typeof resolveFeaturedImageInput>>; basisVersion: ReturnType<typeof parseExpectedVersion>;
}) {
  const { publishedAt, publishAt, author, showAuthor, featured, templateChoice } = patch;
  // `captureInverse` above always runs first (per `core/commands`'s own contract) and
  // either throws or sets `merged` — see the declarations above.
  return updatePost({
    deps: {
      repo: routeDeps.postRepo,
      monitoring: routeDeps.monitoring,
      clock: routeDeps.clock,
      outbox: routeDeps.outbox,
      beforeSaveHook: routeDeps.pluginBeforeSaveHook,
      slugChangeCapture: routeDeps.slugChangeCapture,
      reservedSegments: routeDeps.reservedSegments,
      maxTitleLength: routeDeps.maxTitleLength,
      postPublicPath: routeDeps.postPublicPath,
      isDeepStrictEqual: routeDeps.isDeepStrictEqual,
    },
    // `title`/`slug`/`bodyJson`/`status` are the MERGED values (the caller's own field,
    // or the stored one for an omitted field) — never the raw, possibly-partial input.
    // `basisVersion` is `expectedVersion` forwarded exactly the way `posts/update.ts`
    // forwards it, EXCEPT for a partial patch with no caller-sent `expectedVersion`,
    // where `captureInverse` above upgraded it to `existing.version` so the merge stays
    // atomic. `undefined` (a full four-field call, caller sent nothing) is still what
    // keeps the guard opt-in, so that caller keeps the original last-write-wins save.
    input: {
      workspaceId: routeDeps.workspaceId,
      id,
      title: merged.title,
      slug: merged.slug,
      bodyJson: merged.bodyJson,
      status: merged.status,
      ...withoutUndefined({ source: { publishedAt, publishAt, featuredMediaId, author, showAuthor, featured, expectedVersion: basisVersion, templateChoice } }),
      ...assistantPostAttribution({ principalId: ctx.principal.id }),
      analyticsSource: "assistant",
      // See content_post_create's identical delegatedBy* comment just above.
      delegatedByWorkspaceId: routeDeps.workspaceId,
      delegatedById: ctx.principal.id,
    },
  });
}

export async function updatePostToolPost({ routeDeps, ctx }: { routeDeps: PostToolDeps; ctx: Parameters<ToolHandler>[0] }) {
  const input = requireInputRecord({ input: ctx.input });
  return withSchemaOnRejection({ toolId: "content_post_update", catalog: routeDeps.catalog, isShapeRejection: ({ error }) => isPostShapeRejection({ error }), fn: async () => {
    const id = requireString({ input: input, key: "id" });
    const kind = input.kind === undefined ? undefined : requirePostKind(input);
    // S7 (fix-plan-tool-design-2026-09-24.md) — a PARTIAL patch: each of these four is now
    // independently optional. An omitted one is filled from the stored row inside
    // `captureInverse` below (the one place this handler already reads `existing`), not here —
    // a present-but-invalid value still rejects with the exact same message it always did.
    const patch = parseUpdatePatch(input);
    const featuredMediaId = await resolveFeaturedImageInput(routeDeps, input);
    assertPatchNotEmpty({ patch, featuredMediaId });
    // Validated, not cast — see `expected-version.ts`. `expectedVersion` is optional on
    // `UpdatePostInput`, so anything this handler failed to recognize would coerce to "no basis
    // sent" and be written through as an unguarded save, re-opening the very clobber the guard
    // closes. `PostValidationError` reaches `withSchemaOnRejection` above, which turns it into a
    // schema-decorated `ToolInputError` — a 400 the model can act on, not a silent downgrade.
    const expectedVersion = parseExpectedVersion({ raw: input.expectedVersion });

    const { result } = await executePostToolUpdateCommand({ routeDeps, ctx, id, kind, patch, featuredMediaId, expectedVersion });

    // Mirrors posts/update.ts's/pages/update.ts's identical inline processOutbox call — drains
    // updatePost's entry.published/entry.updated/entry.unpublished event (if any) to SEO's
    // sitemap-cache invalidation subscriber at once. In the agent daemon the outbox is
    // enqueue-only, so this claims nothing and the serving process's background drainer
    // delivers instead (`agent daemon outbox`).
    await routeDeps.processOutbox({ outbox: routeDeps.outbox, bus: routeDeps.bus, clock: routeDeps.clock });

    return { post: toPostWriteResultView({ deps: routeDeps.postToolViewDeps({ routeDeps }), post: result.post }) };
  } });
}
async function executePostToolUpdateCommand({ routeDeps, ctx, id, kind, patch, featuredMediaId, expectedVersion }: {
  routeDeps: PostToolDeps; ctx: Parameters<ToolHandler>[0]; id: string; kind: ReturnType<typeof requirePostKind> | undefined; patch: ReturnType<typeof parseUpdatePatch>;
  featuredMediaId: Awaited<ReturnType<typeof resolveFeaturedImageInput>>; expectedVersion: ReturnType<typeof parseExpectedVersion>;
}, _optional = {}) {
  // The gateway awaits captureInverse before execute, and rolls back only a successful execute.
  let priorPost: PostRecord;
  let merged: { title: string; slug: string; bodyJson: JsonObject; status: PostStatus };
  let basisVersion = expectedVersion;

  ctx.signal.throwIfAborted();
  return routeDeps.executeCommand<{ post: PostRecord }>({
    deps: postCommandDeps(routeDeps),
    command: {
      workspaceId: routeDeps.workspaceId,
      actor: { id: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND },
      summary: `Agent update ${kind ?? "content"} '${id}'`,
      permission: routeDeps.contentWritePermission,
    },
    mutation: {
      entityType: "post",
      entityId: id,
      operation: "update",
      captureInverse: async () => {
        const existing = await loadUpdateTarget({ routeDeps, id, kind });
        await assertTemplateAvailable({ routeDeps, templateChoice: patch.templateChoice, kind: existing.kind });
        // Merge before the HTML guard so an omitted body retains existing.bodyJson's identity.
        merged = mergeUpdatePatch({ patch, existing });
        // Pin an unversioned partial merge to its source row; a full call stays opt-in/last-write-wins.
        if (isPartialPatch(patch) && expectedVersion === undefined) {
          basisVersion = existing.version;
        }
        assertHtmlBodyUnchanged({ id, existing, bodyJson: merged.bodyJson, isDeepStrictEqual: routeDeps.isDeepStrictEqual, contentPostReadToolId: routeDeps.contentPostReadToolId });
        priorPost = existing;
        return updateInverse({ existing, publishedAt: patch.publishedAt, templateChoice: patch.templateChoice, featured: patch.featured });
      },
      execute: () => executePostToolUpdate({ routeDeps, ctx, id, merged, patch, featuredMediaId, basisVersion }),
      captureEntityVersion: ({ result }) => result.post.version,
      rollback: async () => restorePostToolWrite({ routeDeps, ctx, priorPost }),
    },
  });
}

