import { ClientFacingError, defineJsonRoute, ok, routeReply, type RouteReply } from "@jini-ai/core/contracts/server";
import { rejectClientFacing } from "../../../core/client-facing-refusal.js";
import { PostNotFoundError } from "@jini-ai/cms/posts/post";
import type { listPostDocumentRevisions } from "../../../posts/post-update.js";

import type { OutwardErrorMessage } from "../../http/outward-error-message.js";
import { authorizePostRead, type PostRoutePrincipal } from "./shared.js";

/** The carrier's code for the message-only not-found 404; `includeCode: false` keeps it off the wire (this body never carried a code). */
const UNCODED_POST_NOT_FOUND = "POST_NOT_FOUND";
const DOCUMENT_HISTORY_NOT_FOUND = { code: UNCODED_POST_NOT_FOUND, message: "Document was not found" };

/** The deps this route reads. `readPost` is the host's id-or-slug lookup plus its admin post DTO and
 *  published-ever check; `isPostNotFound` recognizes the host's own not-found error. */
export interface PostGetRouteDeps {
  workspaceId: string;
  readPost: (required: { workspaceId: string; idOrSlug: string }) => Promise<{ post: object; everPublished: boolean }>;
  isPostNotFound: (required: { err: unknown }) => boolean;
  /** Words the classified not-found refusal for the caller (see {@link OutwardErrorMessage}). */
  outwardErrorMessage: OutwardErrorMessage;
}

/** Gated by `content.read` (2026-07-16 authz sweep — see `posts/list.ts`'s identical fix/note). */
export const postGetRoute = defineJsonRoute<{ idOrSlug: string }, { post: object }, PostGetRouteDeps, PostRoutePrincipal>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/posts/:postId",
  parse: (raw) => ok({ value: { idOrSlug: String(raw.params.postId ?? "") } }),
  handle: async ({ input, deps, authorize }) => {
    await authorizePostRead({ authorize });
    try {
      // Admin URLs use the slug when one resolves (cleaner than the raw stored id, 2026-08-10) — this
      // route accepts either so an old id-based bookmark/link keeps working (the host's lookup
      // tries id first, falls back to slug; see that function's own doc).
      const { post, everPublished } = await deps.readPost({ workspaceId: deps.workspaceId, idOrSlug: input.idOrSlug });
      return ok({ value: { post: { ...post, everPublished } } });
    } catch (err) {
      // No code: the legacy shape this route has always answered. The copy is the host's outward wording of the not-found error.
      if (deps.isPostNotFound({ err })) {
        const refusal = new ClientFacingError({ apiError: { code: UNCODED_POST_NOT_FOUND, message: err instanceof Error ? deps.outwardErrorMessage({ error: err }) : String(err) } });
        rejectClientFacing({ status: 404, refusal }, { includeCode: false });
      }
      throw err;
    }
  },
});

export interface PostDocumentHistoryRouteDeps {
  workspaceId: string;
  listDocumentRevisions(input: Omit<Parameters<typeof listPostDocumentRevisions>[0], "repo">): ReturnType<typeof listPostDocumentRevisions>;
}

type PostDocumentHistoryOutput = { revisions: Awaited<ReturnType<typeof listPostDocumentRevisions>> };

/** History is an editorial surface and uses the stable post ID for both authorization checks. */
export const postDocumentHistoryRoute = defineJsonRoute<
  { postId: string }, RouteReply<PostDocumentHistoryOutput>, PostDocumentHistoryRouteDeps, PostRoutePrincipal
>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/posts/:postId/revisions",
  parse: raw => ok({ value: { postId: String(raw.params.postId ?? "") } }),
  handle: async ({ input, deps, authorize }) => {
    // Historical text can contain earlier drafts. Fail closed before reading the ledger.
    if (!authorize) throw new Error("Post history has no authorizer");
    await authorize({ permission: "content.read", entityType: "post" }, { entityId: input.postId });
    await authorize({ permission: "content.write", entityType: "post" }, { entityId: input.postId });
    try {
      const revisions = await deps.listDocumentRevisions({ workspaceId: deps.workspaceId, id: input.postId });
      return ok({ value: routeReply({ status: 200, body: { revisions }, headers: { "Cache-Control": "private, no-store" } }) });
    } catch (error) {
      // A missing or unavailable document has the same response as other post reads.
      if (!(error instanceof PostNotFoundError)) throw error;
      return rejectClientFacing({ status: 404, refusal: new ClientFacingError({
        apiError: DOCUMENT_HISTORY_NOT_FOUND,
      }) }, { includeCode: false });
    }
  },
});
export { postVersionsRoute, postVersionRoute } from "./versions.js";
