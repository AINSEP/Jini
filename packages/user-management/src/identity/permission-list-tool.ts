import { toolMetadata } from '@jini-ai/core/tool-metadata/identity';
import { ToolInputError } from "@jini-ai/core";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolRegistration, type AgentToolDefinition } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core";
import { type AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { ToolContributor } from "@jini-ai/core";
import type { PolicyRepoPort, PolicyPermissionRepoPort } from "../core/index.js";

/** Read ports only; no permission grants or user credentials. */
export interface Deps { workspaceId: string; authorize: AuthorizeFn; policyRepo: Pick<PolicyRepoPort, "findById">; policyPermissionRepo: Pick<PolicyPermissionRepoPort, "listByPolicyId">; }

/** Independently derived from the service calls below. */
export const derivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  // policyRepo.findById + policyPermissionRepo.listByPolicyId: reads only.
  ["identity_policy_list_permissions", "none"],
]);
/**
 * Builds the handler with injectable admin-service dependencies.
 * @param deps - Workspace, authorization and service ports.
 * @returns One registration; readOnly follows the independently checked risk.
 * @throws ToolInputError for actionable input refusals; authorization and service failures propagate.
 * @complexity O(1) wiring; handler cost follows the wrapped service.
 */
export function buildRegistrations({ deps, policy: hostPolicy }: { deps: Deps; policy: { permission: string; policyReadToolId: string } }, _optional: Record<string, never> = {}): ToolRegistration[] {
/** Catalog for the admin service exposed through this standalone contributor. */
const catalog: AgentToolDefinition[] = [{
  name: "identity_policy_list_permissions",
  inputExample: { policyId: "example-editor-policy" },
  purpose: "List the permissions and resource constraints granted by one access policy.",
  description: `Reads the permission rows and resource constraints granted by a single access policy in this workspace.
Use when: Explaining what actions a role or policy allows after obtaining its policyId from ${hostPolicy.policyReadToolId}.
Don't use when: Finding available policies and their IDs — use ${hostPolicy.policyReadToolId} instead; listing workspace roles — use identity_role_list instead; changing or attaching a policy — use identity_policy_update or identity_policy_attach instead.
Arguments: policyId (required non-empty string) obtained from ${hostPolicy.policyReadToolId}.
Returns: { policyPermissions } — array of granted permission rows and resource constraints, or an empty array when the policy grants nothing.
Side effects: None; read-only lookup that never grants, revokes, or modifies policies.
Fails when: Caller lacks the required host read permission (ToolPermissionDeniedError), input is not an object or policyId is empty/non-string (ToolInputError), or no policy matches policyId in this workspace (ToolInputError).
Keywords: policy permissions, access grants, role privileges. Examples: "What actions does this access policy allow?" "Show me the permissions granted by the editor policy."`,
  sideEffects: "none",
  authorization: { permission: hostPolicy.permission },
  inputSchema: { type: "object", additionalProperties: false, required: ["policyId"], properties: { policyId: { type: "string", minLength: 1 } } },
}];

  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "identity-policy-list-permissions", catalogModule: "features/identity/permission-list-tool.ts",
    catalog: indexCatalogById({ catalog: catalog }), derivedRisk,
    handlers: { identity_policy_list_permissions: async ctx => {
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: hostPolicy.permission });
      const input = requireInputRecord({ input: ctx.input });
      const policyId = input.policyId;
      if (typeof policyId !== "string" || policyId.trim() === "") throw new ToolInputError({ message: "policyId must be a non-empty string." });
      const policy = await deps.policyRepo.findById({ workspaceId: deps.workspaceId, id: policyId });
      if (!policy) throw new ToolInputError({ message: `policy '${policyId}' was not found. Use ${hostPolicy.policyReadToolId} to find a policy id.` });
      return { policyPermissions: await deps.policyPermissionRepo.listByPolicyId({ workspaceId: deps.workspaceId, policyId }) };
    } },
  });
}
/** Installs this distinct domain without replacing its existing sibling tools. */
export function contributeIdentityPolicyListPermissionsTools({ policy }: { policy: { permission: string; policyReadToolId: string } }, _optional: Record<string, never> = {}): ToolContributor<Deps, unknown> {
  return { domain: "identity-policy-list-permissions", build: deps => buildRegistrations({ deps, policy }), risk: derivedRisk };
}
