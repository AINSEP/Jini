import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import type { ExternalMcpDeleteEnvelope } from "@jini-ai/core/contracts/site/cms-external-mcp";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

import { authorizeExternalMcp, externalMcpParam, type ExternalMcpRoutePrincipal } from "./shared.js";

/** Host collaborator: removes one row. @returns Whether a row was removed. */
type ExternalMcpDeleteServerFn = (required: { workspaceId: string; serverId: string }) => Promise<boolean>;

/** Host collaborator: the federation hot-reload trigger; `lowered` names connections whose access drops now. */
type ExternalMcpRosterChangedFn = (optional?: { lowered: { serverIds: string[] } }) => Promise<unknown>;

/** The deps this route reads: the runtime's built-in provenance check and the host's delete. */
interface ExternalMcpDeleteRouteDeps {
  workspaceId: string;
  isBuiltInServer: (required: { serverId: string }, optional?: Record<string, never>) => boolean;
  deleteServer: ExternalMcpDeleteServerFn;
  /** Optional: the host's roster reload, so the running assistant drops the connection now. */
  notifyRosterChanged?: ExternalMcpRosterChangedFn | undefined;
}

/** Tells the running assistant to drop the removed connection.
 * The row is already gone, so a failure is not an error response (a retry would answer 404): it
 * only means the assistant may still hold the connection.
 * @returns Whether a restart is still needed to end that connection. */
async function dropFromRunningAssistant({ notify, serverId }: { notify: ExternalMcpRosterChangedFn | undefined; serverId: string }): Promise<boolean> {
  if (!notify) return true;
  try {
    await notify({ lowered: { serverIds: [serverId] } });
    return false;
  } catch {
    return true;
  }
}

/**
 * DELETE one external MCP server from the workspace's roster.
 *
 * Answers 404 when no row was removed rather than reporting success for an id that never existed —
 * a silent success here would tell an operator a server is gone when what actually happened is that
 * they deleted a typo and the real one is still configured and still being launched at every boot.
 *
 * Its tools refuse from the next call — `external-mcp-revocation.ts`'s per-call gate re-reads the
 * row on every federated call and refuses one whose row is gone. A host that passes
 * `notifyRosterChanged` has its running assistant close the connection and drop the tools now, so
 * `restartRequired` is false once that succeeds. Without it, or when it fails, `restartRequired` is
 * true because the running assistant may still hold the open connection and list the tools until it
 * restarts. The delete itself is permanent either way.
 */
export const externalMcpDeleteRoute = defineJsonRoute<{ serverId: string }, ExternalMcpDeleteEnvelope, ExternalMcpDeleteRouteDeps, ExternalMcpRoutePrincipal>({
  method: "delete",
  path: "/api/admin/v1/workspaces/:workspaceId/mcp-servers/:serverId",
  parse: (raw) => ok({ value: { serverId: externalMcpParam({ params: raw.params, name: "serverId" }) } }),
  handle: async ({ input, deps, authorize }) => {
    await authorizeExternalMcp({ authorize });
    if (deps.isBuiltInServer({ serverId: input.serverId })) rejectRoute({ status: 409, error: "built-in MCP connections cannot be removed", code: "BUILT_IN_CONNECTION" });
    const removed = await deps.deleteServer({ workspaceId: deps.workspaceId, serverId: input.serverId });
    if (!removed) rejectRoute({ status: 404, error: "external MCP server was not found", code: "NOT_FOUND" });
    const restartRequired = await dropFromRunningAssistant({ notify: deps.notifyRosterChanged, serverId: input.serverId });
    return ok({ value: { removed: true, restartRequired } });
  },
});
