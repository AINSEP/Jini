import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import type { updatePolicy } from "../../../server/admin-crud-service.js";
import { toAdminPolicyResponse, type AdminPolicyResponse } from "../../http/users.js";
import { ACCESS_UPDATE_ERRORS, accessExpectedVersion, accessBody, accessPathParam, optionalString, type AccessServiceRouteDeps } from "./access-shared.js";
import { userActorId, rejectUserError, type UserRoutePrincipal } from "./shared.js";

/** The deps this route reads: the workspace, the identity services' deps bag and the service it calls. */
export interface PolicyUpdateRouteDeps extends AccessServiceRouteDeps {
  /** Injected: the service lives in the node `./server` entry; the host binds it. */
  updatePolicy: typeof updatePolicy;
}

/** The two writable PATCH fields — `undefined` means "leave unchanged" — plus the target id. */
interface PolicyUpdateInput { policyId: string; name: string | undefined; description: string | undefined; expectedVersion?: unknown }

/**
 * PATCH policies/:policyId — `UPDATE_POLICY` (SPEC-006 0.6.0, REQ-18) — rename/re-describe a
 * non-built-in, non-frozen policy. Gated by `role.manage`; a built-in or frozen target is refused
 * `VALIDATION_ERROR` (INV-06/AC-26, AC-30).
 */
export const policyUpdateRoute = defineJsonRoute<PolicyUpdateInput, { policy: AdminPolicyResponse }, PolicyUpdateRouteDeps, UserRoutePrincipal>({
  method: "patch",
  path: "/api/admin/v1/workspaces/:workspaceId/policies/:policyId",
  parse: (raw) => {
    const body = accessBody({ body: raw.body });
    return ok({ value: { policyId: accessPathParam({ params: raw.params, name: "policyId" }), name: optionalString({ value: body.name }), description: optionalString({ value: body.description }), expectedVersion: body.expectedVersion } });
  },
  handle: async ({ input, deps, context }, { reporter } = {}) => {
    const callerPrincipalId = userActorId({ context });
    // Outside the `try`: a malformed basis is a 400 refusal, not a service error to map.
    const expectedVersion = accessExpectedVersion({ value: input.expectedVersion });
    try {
      const { policy } = await deps.updatePolicy(
        { deps: deps.identityServiceDeps(), input: { workspaceId: deps.workspaceId, callerPrincipalId, policyId: input.policyId } },
        { name: input.name, description: input.description, expectedVersion },
      );
      return ok({ value: { policy: toAdminPolicyResponse(policy) } });
    } catch (err) {
      return rejectUserError({ err, rungs: ACCESS_UPDATE_ERRORS }, { reporter });
    }
  },
});
