import { ClientFacingError, defineJsonRoute, ok, routeReply, type RouteReply } from "@jini-ai/core/contracts/server";
import { rejectClientFacing } from "../../../core/client-facing-refusal.js";
import { PostNotFoundError, PostValidationError, type PostRepoPort } from "../../../posts/post.js";
import { listPostVersions, readPostVersion, comparePostVersions } from "../../../core/post-versions.js";
import type { PostRoutePrincipal } from "./shared.js";

type Input = { postId: string; revisionId?: string | undefined; before?: string | undefined; limit?: string | undefined; compareWith?: string | undefined };
type Deps = { workspaceId: string; repo: PostRepoPort };

async function history(deps: Deps, input: Input) {
  const scope = { repo: deps.repo, workspaceId: deps.workspaceId, postId: input.postId };
  if (!input.revisionId) return listPostVersions({ ...scope,
    before: input.before === undefined ? undefined : Number(input.before),
    limit: input.limit === undefined ? undefined : Number(input.limit) });
  const result = await readPostVersion({ ...scope, revisionId: input.revisionId });
  if (!input.compareWith) return result;
  const other = await readPostVersion({ ...scope, revisionId: input.compareWith });
  return { ...result, differences: comparePostVersions({ left: other.revision, right: result.revision }) };
}

function versionRoute(path: string) {
  return defineJsonRoute<Input, RouteReply<object>, Deps, PostRoutePrincipal>({
    method: "get", path,
    parse: raw => ok({ value: { postId: String(raw.params.postId ?? ""), revisionId: raw.params.revisionId,
      limit: parameter(raw.query.limit), before: parameter(raw.query.before), compareWith: parameter(raw.query.compareWith) } }),
    handle: async ({ input, deps, authorize }) => {
      if (!authorize) throw new Error("Post history has no authorizer");
      await authorize({ permission: "content.read", entityType: "post" }, { entityId: input.postId });
      await authorize({ permission: "content.write", entityType: "post" }, { entityId: input.postId });
      try {
        return ok({ value: routeReply({ status: 200, body: await history(deps, input), headers: { "Cache-Control": "private, no-store" } }) });
      } catch (error) {
        if (!(error instanceof PostNotFoundError || error instanceof PostValidationError)) throw error;
        const missing = error instanceof PostNotFoundError;
        return rejectClientFacing({ status: missing ? 404 : 400, refusal: new ClientFacingError({
          apiError: { code: missing ? "POST_NOT_FOUND" : "VALIDATION_ERROR", message: error.message },
        }) });
      }
    },
  });
}

const base = "/api/admin/v1/workspaces/:workspaceId/posts/:postId/versions";
export const postVersionsRoute = versionRoute(base);
export const postVersionRoute = versionRoute(base + "/:revisionId");

function parameter(value: unknown): string | undefined {
  return value === undefined ? undefined : String(value);
}
