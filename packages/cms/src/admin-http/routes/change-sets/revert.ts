import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { defineJsonRoute, ok, type JsonRouteAuthorize } from "@jini-ai/core/contracts/server";
import { RouteRefusalError, rejectRoute } from "@jini-ai/core/errors/route-refusal";
import type { ChangeSetRecord, MutationActor } from "@jini-ai/core/contracts/events";

import {
  ChangeSetInvalidStatusError, ChangeSetNotFoundError, RevertConflictError, RevertForbiddenError, RevertNotPossibleError,
  revertChangeSet, type RevertChangeSetDeps, type RevertChangeSetOptional,
} from "../../../core/commands/revert.js";
import type { RevertRegistry } from "../../../core/commands/appliers.js";
import { authorizeChangeSet, changeSetIdParam, type ChangeSetRoutePrincipal } from "./shared.js";

/** The deps this route reads: the service's own collaborators (all required here, the host decides
 *  explicitly), the registry it reverts through, and the host's change-set header DTO. */
export interface ChangeSetRevertRouteDeps extends Required<Pick<RevertChangeSetDeps, "changeSets" | "clock" | "idGen" | "outbox" | "transaction">> {
  workspaceId: string;
  /** The SAME registry the host's agent revert tool uses — one shared instance, so a human revert and an
   *  agent revert can never disagree on what a change set's inverse is. */
  revertRegistry: RevertRegistry;
  toChangeSetHeader: (required: { changeSet: ChangeSetRecord }) => object;
}

/** Preserve the ordered refusals and typed revert details; unexpected errors retain their identity. */
function rejectRevertError({ err }: { err: unknown }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): never {
  if (err instanceof ChangeSetNotFoundError) rejectRoute({ status: 404, error: recordFailureCopy({ error: err, step: "Revert change set", operation: "http.route", message: "This change set could not be found. Refresh the change history." }, { reporter }), code: "CHANGE_SET_NOT_FOUND" });
  if (err instanceof ChangeSetInvalidStatusError) rejectRoute({ status: 409, error: recordFailureCopy({ error: err, step: "Revert change set", operation: "http.route", message: "Only applied change sets can be reverted." }, { reporter }), code: "CHANGE_SET_INVALID_STATUS" });
  if (err instanceof RevertForbiddenError) throw new RouteRefusalError({
    status: 403, body: { error: recordFailureCopy({ error: err, step: "Revert change set", operation: "http.route", message: REVERT_FORBIDDEN_COPY.get(err.reasonCode) ?? ITEM_PERMISSION_DENIED_MESSAGE }, { reporter }), code: "REVERT_FORBIDDEN", details: { reason: err.reasonCode } },
  });
  if (err instanceof RevertConflictError) throw new RouteRefusalError({
    status: 409, body: { error: recordFailureCopy({ error: err, step: "Revert change set", operation: "http.route", message: "A newer edit conflicts with this revert. Review the current version before trying again." }, { reporter }), code: "REVERT_CONFLICT", details: { currentVersion: err.currentVersion, currentActorId: err.currentActorId } },
  });
  if (err instanceof RevertNotPossibleError) rejectRoute({ status: 422, error: recordFailureCopy({ error: err, step: "Revert change set", operation: "http.route", message: "This change set cannot be undone automatically." }, { reporter }), code: "REVERT_NOT_POSSIBLE" });
  throw err;
}

/** Plain words for a denied item; the host's own denial (permission, grant detail) is never echoed. */
const ITEM_PERMISSION_DENIED_MESSAGE = "You don't have permission to undo one of the changes in this set.";

const REVERT_FORBIDDEN_COPY: ReadonlyMap<string, string> = new Map([
  ["AGENT_CANNOT_FORCE", "An agent cannot force this revert. Ask a person with permission to review the conflict."],
  ["ITEM_CANNOT_FORCE", "You cannot force this revert. Keep the newer version and edit it again if needed."],
]);

/**
 * The per-item authorizer `revertChangeSet` asks for each policy-bearing item, closing over this
 * request's own authorizer. Only a classified 403 refusal from the item check becomes a
 * `RevertForbiddenError` (plain words, nothing from the host's denial echoed); any other failure
 * propagates unchanged so the host answers it as an unexpected error.
 * @complexity O(1) plus the injected authorizer.
 */
function itemAuthorizer(
  { authorize }: { authorize: JsonRouteAuthorize },
  _optional: Record<string, never> = {},
): NonNullable<RevertChangeSetOptional["authorizeItem"]> {
  return async ({ permission, entityType, entityId }) => {
    try {
      await authorize({ permission, entityType }, { entityId });
    } catch (err) {
      if (err instanceof RouteRefusalError && err.response.status === 403) {
        throw new RevertForbiddenError(ITEM_PERMISSION_DENIED_MESSAGE, "ITEM_PERMISSION_DENIED");
      }
      throw err;
    }
  };
}

/** The authenticated principal; a mount without one is a wiring bug, so it fails closed (before authorizing, as the host did). */
function revertPrincipal({ context }: { context: ChangeSetRoutePrincipal | undefined }, _optional: Record<string, never> = {}): ChangeSetRoutePrincipal {
  if (!context) throw new Error("change-sets admin route has no authenticated principal");
  return context;
}

/**
 * The attribution an admin-route revert carries. The route is an authenticated admin command, so
 * the channel says `user`, unless the authenticated principal itself is an agent or a named system
 * identity. An API key is a credential its owner issued, not an assistant run, so it stays `user`.
 * The kind is never read from the shape of the id.
 *
 * @complexity O(1).
 */
function revertActor({ principal }: { principal: ChangeSetRoutePrincipal }, _optional: Record<string, never> = {}): MutationActor {
  const kind = principal.kind === "agent" || principal.kind === "system" ? principal.kind : "user";
  return { id: principal.id, kind };
}

/**
 * POST revert an applied change set (SPEC-001 REQ-07/08/10).
 *
 * Gated by the existing `changeset.revert` permission, checked directly via `authorize()` —
 * `revertChangeSet` is a standalone `core/commands` function called directly by this route, not
 * routed through `executeCommand` (that gateway wraps forward mutations, not reverts), so this
 * uses the same in-route pattern as `members/disable.ts` rather than the gateway pair.
 *
 * Task 14b (2026-09-18): accepts an optional `force: true` body field, which is itself the
 * "operator explicitly clicked through a warning" signal — the same shape
 * `@jini-ai/db/recovery/recovery-orchestrator`'s `disclosureAcknowledged` uses (a single
 * strictly-`=== true` boolean the caller must deliberately set), not the full
 * `gated-mutations` plan -> confirm -> execute token ceremony, which is a separate, heavier
 * primitive this route has no other reason to adopt. `force` is forwarded to `revertChangeSet`
 * alongside `principal.kind` so the agent-cannot-force rule is enforced once, in `core/commands`,
 * not re-implemented at this layer.
 *
 * Items whose registered reverter declares a policy are also authorized one by one, through this
 * same request's authorizer, after the outer `changeset.revert` check: a grant to revert ordinary
 * audited changes must not confer a stricter write authority. A denied item and a force on a kind
 * that never allows one both answer 403 `REVERT_FORBIDDEN` with their reason.
 */
export const changeSetRevertRoute = defineJsonRoute<{ changeSetId: string; force: boolean }, { changeSet: object }, ChangeSetRevertRouteDeps, ChangeSetRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/change-sets/:changeSetId/revert",
  // The body is optional; only a literal `true` forces (anything else, including the string "true", does not).
  parse: (raw) => ok({ value: { changeSetId: changeSetIdParam(raw.params), force: (raw.body as { force?: unknown } | null | undefined)?.force === true } }),
  handle: async ({ input, deps, context, authorize }, { reporter } = {}) => {
    const principal = revertPrincipal({ context });
    await authorizeChangeSet({ authorize, permission: "changeset.revert" }, { entityId: input.changeSetId });
    try {
      // The outer authorizeChangeSet call already refused a missing authorizer.
      const authorizeItem = itemAuthorizer({ authorize: authorize! });
      const reverted = await revertChangeSet({
        deps: { changeSets: deps.changeSets, registry: deps.revertRegistry, clock: deps.clock, idGen: deps.idGen, outbox: deps.outbox, transaction: deps.transaction },
        input: { workspaceId: deps.workspaceId, changeSetId: input.changeSetId, force: input.force, principalKind: principal.kind, actor: revertActor({ principal }) },
      }, { actorId: principal.id, authorizeItem });
      return ok({ value: { changeSet: deps.toChangeSetHeader({ changeSet: reverted }) } });
    } catch (err) {
      return rejectRevertError({ err }, { reporter });
    }
  },
});
