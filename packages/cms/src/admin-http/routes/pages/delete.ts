import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import {
  contentDeleteRungs, contentWriteActorId, findPageOrNotFound, idempotencyKeyOf, pathParam, rejectContentWriteError, runContentCommand,
  type ContentEntry, type ContentErrorTest, type ContentWriteBaseDeps, type ContentWriteRoutePrincipal, type PageLookupDeps,
} from "../posts/shared.js";

/** The deps this route reads. Callbacks taking the host's prior record are methods (the host's record type is wider). */
interface PageDeleteRouteDeps extends ContentWriteBaseDeps, PageLookupDeps {
  /** The host's soft delete (the same trash marker as a post's). */
  trashEntry: (required: { workspaceId: string; id: string; actorId: string; kind?: "page" }) => Promise<{ post: ContentEntry }>;
  restoreEntry(required: { prior: ContentEntry; actorId: string }): Promise<void>;
  postErrors: { isNotFound: ContentErrorTest; isConflict: ContentErrorTest };
}

/**
 * DELETE a Page — a soft delete through the command gateway, mirroring the post delete (`content.write`,
 * `Idempotency-Key` via `readHeaders: ["idempotency-key"]`, inline drain, the trashed row as the body).
 * Acts on the raw `:pageId` and refuses any row that is not a page. No body cap, no plugin hook.
 */
export const pageDeleteRoute = defineJsonRoute<{ pageId: string; idempotencyKey: string | undefined }, object, PageDeleteRouteDeps, ContentWriteRoutePrincipal>({
  method: "delete",
  path: "/api/admin/v1/workspaces/:workspaceId/pages/:pageId",
  parse: (raw) => ok({ value: { pageId: pathParam({ params: raw.params, name: "pageId" }), idempotencyKey: idempotencyKeyOf({ headers: raw.headers }) } }),
  handle: async ({ input, deps, context }) => {
    const actorId = contentWriteActorId({ context, family: "pages" });
    try {
      const { pageId } = input;
      let prior!: ContentEntry;
      const result = await runContentCommand({ deps, command: {
        actorId, idempotencyKey: input.idempotencyKey, summary: `Delete page ${pageId}`, entityId: pageId, operation: "delete",
        captureInverse: async () => {
          prior = await findPageOrNotFound({ deps, pageId });
          return { deletedAt: null };
        },
        execute: () => deps.trashEntry({ workspaceId: deps.workspaceId, id: pageId, actorId, kind: "page" }),
        // The gateway completes captureInverse before executing or rolling back the mutation.
        rollback: () => deps.restoreEntry({ prior, actorId }),
      } });
      await deps.drainOutbox();
      return ok({ value: deps.toAdminPostResponse({ post: result.post }) });
    } catch (err) {
      return rejectContentWriteError({ err, rungs: contentDeleteRungs({ errors: deps.postErrors }) });
    }
  },
});
