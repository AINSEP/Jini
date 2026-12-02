import type { IdGenerator, UUID } from "@jini-ai/core/primitives";
import type { PolicyPermissionRepoPort } from "@jini-ai/core/contracts/site/user-management";

/** Boot phases decide whether a grant is missing; this write preserves their ID and save order. */
export function saveUnscopedPermission({ policyPermissions, idGen, workspaceId, policyId, permission }: {
  policyPermissions: PolicyPermissionRepoPort; idGen: IdGenerator; workspaceId: UUID; policyId: UUID; permission: string;
}): Promise<void> {
  return policyPermissions.save({ id: idGen.newId(), workspaceId, policyId, permission, resourceType: null, constraintJson: null });
}
