import { adaptLegacyAuthorize, requireInputRecord, requireToolPermission, ToolInputError, type ToolExecutionContext } from "@jini-ai/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";

/** Preserve each handler's permission and timing while sharing the mail entity scope. */
export function requireMailToolPermission({ deps, ctx, name }: {
  deps: { authorize: AuthorizeFn; workspaceId: string }; ctx: ToolExecutionContext; name: string;
}, _options: Record<string, never> = {}): Promise<unknown> {
  return requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: name }, { entityType: "mail" });
}

/** Normalize only provider ids; each caller retains its own recovery hint and validation order. */
export function readProviderId({ input, sourceTool }: { input: unknown; sourceTool: string }, _options: Record<string, never> = {}): string {
  const record = requireInputRecord({ input });
  const providerId = typeof record.providerId === "string" ? record.providerId.trim() : "";
  if (!providerId) throw new ToolInputError({ message: `providerId must be an installed provider id from ${sourceTool}.` });
  return providerId;
}
