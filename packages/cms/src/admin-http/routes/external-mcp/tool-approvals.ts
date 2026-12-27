import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import type {
  ExternalMcpToolApprovalDto, ExternalMcpToolApprovalRevokeEnvelope, ExternalMcpToolApprovalsEnvelope,
} from "@jini-ai/core/contracts/site/cms-external-mcp";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

import { authorizeExternalMcp, externalMcpParam, type ExternalMcpRoutePrincipal } from "./shared.js";

/**
 * @file The Integrations "Always allow" list (owner call 2026-09-28): which remote tools the site
 * owner told the approval card to stop asking about, per external MCP server, and a revoke for each.
 *
 * Reads and deletes `external_mcp_tool_approvals` rows (`Jini packages/mcp/src/federation/tool-approvals.ts`).
 * Revoking is reversible — the tool's next call just shows the card again — so there is no confirm
 * step anywhere on this path. Granting stays on the card: a grant is pinned to a fingerprint of the
 * tool exactly as the running daemon admitted it, which only the card's own call path has.
 *
 * The fingerprint is never sent: it is a hash the page has no use for. The list port may hand back
 * the store's whole rows, so the route projects each one to the four `ExternalMcpToolApprovalDto`
 * fields explicitly; any extra store field stays off the wire.
 */

/**
 * Lists this workspace's saved grants. Its rows may carry more than the DTO (e.g. the fingerprint);
 * the route sends only the DTO's fields.
 */
type ExternalMcpToolApprovalsLister = (
  required: { readonly workspaceId: string },
  optional?: Record<string, never>,
) => Promise<readonly ExternalMcpToolApprovalDto[]>;

/** Removes one saved grant; `false` when none was saved for that tool. */
type ExternalMcpToolApprovalRevoker = (
  required: { readonly workspaceId: string; readonly serverId: string; readonly toolName: string },
  optional?: Record<string, never>,
) => Promise<boolean>;

/** The list route's deps: its workspace and the host's list port. */
interface ExternalMcpToolApprovalsListRouteDeps {
  workspaceId: string;
  listApprovals: ExternalMcpToolApprovalsLister;
}

/** The revoke route's deps: its workspace and the host's revoke port. */
interface ExternalMcpToolApprovalRevokeRouteDeps {
  workspaceId: string;
  revokeApproval: ExternalMcpToolApprovalRevoker;
}

/** The administrative slice of the federated runner's reusable approval repository. */
interface ReusableApprovalAdminStore {
  listByScope(input: Record<string, never>, options: { scope: string }): Promise<readonly ExternalMcpToolApprovalDto[]>;
  delete(input: { serverId: string; toolName: string }, options: { scope: string }): Promise<boolean>;
}

/**
 * Bind both route specs to the runner's `approvals.always` repository. A host resolves the
 * workspace and the matching runner scope before creating these request dependencies.
 * @complexity O(1) plus one repository call per operation.
 */
export function bindExternalMcpToolApprovalStore(required: {
  workspaceId: string;
  scope: string;
  store: ReusableApprovalAdminStore;
}, _optional: Record<string, never> = {}): ExternalMcpToolApprovalsListRouteDeps & ExternalMcpToolApprovalRevokeRouteDeps {
  const { workspaceId, scope, store } = required;
  // A missing scope could select the repository's default partition.
  if (!scope.trim()) throw new TypeError("A workspace approval scope is required.");
  return {
    workspaceId,
    listApprovals: () => store.listByScope({}, { scope }),
    revokeApproval: ({ serverId, toolName }) => store.delete({ serverId, toolName }, { scope }),
  };
}

/** The four wire fields of one grant, and nothing else the store row carries. @complexity O(1). */
function toApprovalDto({ serverId, toolName, grantedByPrincipalId, grantedAt }: ExternalMcpToolApprovalDto, _optional: Record<string, never> = {}): ExternalMcpToolApprovalDto {
  return { serverId, toolName, grantedByPrincipalId, grantedAt };
}

/** GET the saved "Always allow" grants, sorted by server then tool. */
export const externalMcpToolApprovalsListRoute = defineJsonRoute<Record<string, never>, ExternalMcpToolApprovalsEnvelope, ExternalMcpToolApprovalsListRouteDeps, ExternalMcpRoutePrincipal>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/mcp-servers/tool-approvals",
  parse: () => ok({ value: {} }),
  handle: async ({ deps, authorize }) => {
    await authorizeExternalMcp({ authorize });
    const rows = await deps.listApprovals({ workspaceId: deps.workspaceId });
    const approvals = rows
      .map((row) => toApprovalDto(row))
      .sort((a, b) => a.serverId.localeCompare(b.serverId) || a.toolName.localeCompare(b.toolName));
    return ok({ value: { approvals } });
  },
});

/** DELETE one saved grant; 404 when none was saved for that tool. */
export const externalMcpToolApprovalRevokeRoute = defineJsonRoute<{ serverId: string; toolName: string }, ExternalMcpToolApprovalRevokeEnvelope, ExternalMcpToolApprovalRevokeRouteDeps, ExternalMcpRoutePrincipal>({
  method: "delete",
  path: "/api/admin/v1/workspaces/:workspaceId/mcp-servers/:serverId/tool-approvals/:toolName",
  parse: (raw) => ok({ value: { serverId: externalMcpParam({ params: raw.params, name: "serverId" }), toolName: externalMcpParam({ params: raw.params, name: "toolName" }) } }),
  handle: async ({ input, deps, authorize }) => {
    await authorizeExternalMcp({ authorize });
    const removed = await deps.revokeApproval({ workspaceId: deps.workspaceId, serverId: input.serverId, toolName: input.toolName });
    if (!removed) rejectRoute({ status: 404, error: "no Always allow is saved for that tool", code: "NOT_FOUND" });
    return ok({ value: { removed: true } });
  },
});
