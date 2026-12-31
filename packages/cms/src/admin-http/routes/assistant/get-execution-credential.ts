import { credentialSelection, credentialView, type CredentialSelection } from "./execution-credential-view.js";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import { assistantActorId, type AssistantRoutePrincipal } from "./shared.js";

/** Reads the caller's own execution credential safe view. Injected: the sealed store is the host's. */
type ExecutionCredentialReadFn = (required: CredentialSelection & { workspaceId: string; principalId: string }) => Promise<unknown>;

/** The deps this route reads. */
interface AssistantGetExecutionCredentialRouteDeps {
  workspaceId: string;
  readExecutionCredential: ExecutionCredentialReadFn;
}

/**
 * GET the calling admin's OWN BYOK execution credential — never the key itself, only whether one is
 * set and what it ends in. Scoped to `(workspaceId, session principal)`: there is no `:principalId`
 * in the path and none accepted from the request — an admin can only ever read their own row, by
 * construction, not by an authorization check. The safe hint uses a server-only open that degrades
 * to no hint, so this cannot fail on a misconfigured site key.
 */
export const assistantGetExecutionCredentialRoute = defineJsonRoute<CredentialSelection, { data: unknown }, AssistantGetExecutionCredentialRouteDeps, AssistantRoutePrincipal>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/assistant/execution-credential",
  parse: credentialSelection,
  handle: async ({ input, deps, context }) => {
    const principalId = assistantActorId({ context });
    return ok({ value: { data: credentialView(await deps.readExecutionCredential({ ...input, workspaceId: deps.workspaceId, principalId })) } });
  },
});
