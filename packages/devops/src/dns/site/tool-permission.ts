import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core";
import type { DnsChangeToolDeps } from "./tool-deps.js";

/** One DNS permission check; each handler still chooses and orders its permissions. */
export async function authorizeDnsTool({ deps, principalId, permission }: {
  deps: Pick<DnsChangeToolDeps, "workspaceId" | "authorize">; principalId: string; permission: string;
}): Promise<void> {
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId, permission }, { entityType: "domain-dns" });
}
