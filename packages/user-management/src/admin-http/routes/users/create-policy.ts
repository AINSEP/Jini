import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import type { createPolicy } from "../../../server/grant-service.js";
import { toAdminPolicyResponse, type AdminPolicyResponse } from "../../http/users.js";
import { ACCESS_CREATE_ERRORS, accessBody, optionalString, type AccessServiceRouteDeps } from "./access-shared.js";
import { userActorId, rejectUserError, type UserRoutePrincipal } from "./shared.js";

/** The deps this route reads: the workspace, the identity services' deps bag and the service it calls. */
export interface PolicyCreateRouteDeps extends AccessServiceRouteDeps {
  /** Injected: the service lives in the node `./server` entry; the host binds it. */
  createPolicy: typeof createPolicy;
}

/**
 * POST policies — `CREATE_POLICY` (state.spec §3). Gated by `role.manage`;
 * always mints `isBuiltin=false` and `isFrozen=false`.
 */
export const policyCreateRoute = defineJsonRoute<{ name: string; description: string | undefined }, { policy: AdminPolicyResponse }, PolicyCreateRouteDeps, UserRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/policies",
  // This route's `name`/`description` POST fields, read off an untyped body in one place.
  parse: (raw) => {
    const body = accessBody({ body: raw.body });
    return ok({ value: { name: String(body.name ?? ""), description: optionalString({ value: body.description }) } });
  },
  handle: async ({ input, deps, context }, { reporter } = {}) => {
    const callerPrincipalId = userActorId({ context });
    try {
      const { policy } = await deps.createPolicy(
        { deps: deps.identityServiceDeps(), input: { workspaceId: deps.workspaceId, callerPrincipalId, name: input.name } },
        { description: input.description },
      );
      return ok({ value: { policy: toAdminPolicyResponse(policy) } });
    } catch (err) {
      return rejectUserError({ err, rungs: ACCESS_CREATE_ERRORS }, { reporter });
    }
  },
}, { successStatus: 201 });
