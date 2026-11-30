import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";

export function server({ serverId, workspaceId = "ws" }: { serverId: string; workspaceId?: string }, _optional = {}): ExternalMcpServerRecord {
  return { workspaceId, serverId, label: serverId, provisionedByPluginId: null,
    transport: "stdio", authMode: "none", enabled: true, command: "server", url: null, args: null,
    allowedToolNames: null, writeAllowedToolNames: null, writeGrantsUpdatedByPrincipalId: null,
    writeGrantsUpdatedAt: null, envNames: null, sealedEnv: null, sealedOAuth: null,
    oauthProviderId: null, oauthGrant: null, oauthClientId: null, oauthEndpointsJson: null,
    oauthScopesJson: null, oauthStatus: null, oauthExpiresAt: null, oauthTokenEnvName: null,
    oauthRefreshLeaseUntil: null, aadVersion: 1, oauthAadVersion: 1,
    createdAt: "stamp", updatedAt: "stamp", version: 1 };
}
