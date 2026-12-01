import type { AdminExternalMcpConnectStart, AdminExternalMcpServer, AdminExternalMcpServerInput, ExternalMcpDeleteEnvelope, ExternalMcpToolApprovalDto } from "@jini-ai/core/contracts/site/cms-external-mcp";
import type { AdminExternalMcpAdmissionsSnapshot, AdminExternalMcpConfigFailure, AdminExternalMcpProbeResult, AdminFederatedAdmissionEntry } from "@jini-ai/core/contracts/hosted-mcp";
import type { AdminWebhookDeliveryResponse, AdminWebhookSubscriptionResponse } from "@jini-ai/core/contracts/site/cms-integrations";
import type { AgentPluginFiles, AgentPluginListRow } from "../../../agent-plugins/models.js";

/** The host's authenticated admin request — it owns the base URL, authentication, retries, error
 *  decoding and failure publishing, so this client only names paths, methods and bodies. */
export type IntegrationsRequestFn = <T>(required: { path: string }, optional?: { init?: RequestInit }) => Promise<T>;

/** What the host injects into {@link createIntegrationsApi}. */
interface IntegrationsApiDeps {
  /** The host's authenticated admin request. */
  request: IntegrationsRequestFn;
  /** The workspace every integrations path is scoped under (`/workspaces/<id>/...`). */
  workspaceId: string;
}

/** The daemon sends admission arrays under a required report; keep malformed reports fail-fast.
 * Older daemons omit isPreset, so its absence must survive normalization. */
interface RawAdmissionConnection {
  readonly connectionId: string;
  readonly isPreset?: boolean;
  readonly report: Pick<AdminFederatedAdmissionEntry,
    "admitted" | "refused" | "allowlistedButAbsent" | "writeAllowedButNotAllowlisted">;
}

/** Flatten the nested wire report without inventing defaults or copying its arrays. */
function flattenAdmissionConnection(raw: RawAdmissionConnection): AdminFederatedAdmissionEntry {
  return {
    connectionId: raw.connectionId,
    admitted: raw.report.admitted,
    refused: raw.report.refused,
    allowlistedButAbsent: raw.report.allowlistedButAbsent,
    writeAllowedButNotAllowlisted: raw.report.writeAllowedButNotAllowlisted,
    ...(raw.isPreset !== undefined ? { isPreset: raw.isPreset } : {}),
  };
}

/** The webhook subscription and delivery calls. */
function createWebhooksApi({ request, workspaceId }: IntegrationsApiDeps) {
  return {
  listIntegrationSubscriptions: () =>
    request<{ subscriptions: AdminWebhookSubscriptionResponse[] }>(
      { path: `/workspaces/${workspaceId}/integrations/subscriptions` }
    ),
  createIntegrationSubscription: (input: { label: string; targetUrl: string; topics: string[] }) =>
    request<{ subscription: AdminWebhookSubscriptionResponse }>(
      { path: `/workspaces/${workspaceId}/integrations/subscriptions` },
      { init: { method: "POST", body: JSON.stringify(input) } }
    ),
  pauseIntegrationSubscription: (
    { id, paused }: { id: string; paused: boolean },
    _options: Record<string, never> = {}
  ) =>
    request<{ subscription: AdminWebhookSubscriptionResponse }>(
      { path: `/workspaces/${workspaceId}/integrations/subscriptions/${encodeURIComponent(id)}/pause` },
      { init: { method: "POST", body: JSON.stringify({ paused }) } }
    ),
  deleteIntegrationSubscription: ({ id }: { id: string }, _optional: Record<string, never> = {}) =>
    request<{ subscription: AdminWebhookSubscriptionResponse }>(
      { path: `/workspaces/${workspaceId}/integrations/subscriptions/${encodeURIComponent(id)}` },
      { init: { method: "DELETE" } }
    ),
  listIntegrationDeliveries: ({ subscriptionId }: { subscriptionId: string }, _optional: Record<string, never> = {}) =>
    request<{ deliveries: AdminWebhookDeliveryResponse[] }>(
      { path: `/workspaces/${workspaceId}/integrations/subscriptions/${encodeURIComponent(subscriptionId)}/deliveries` }
    ),
  };
}

function createExternalMcpOAuthCalls({ request, workspaceId }: IntegrationsApiDeps) {
  return {
    /** Starts an OAuth sign-in for one saved server. `redirect_required` carries the provider URL to
     *  open; `device_code` carries a code the operator types at `verificationUri`, then
     *  {@link api.pollExternalMcpOAuthDevice} reports when it lands. */
    connectExternalMcpOAuth: ({ serverId }: { serverId: string }, options: { destination?: "shared" } = {}) =>
      request<{ auth: AdminExternalMcpConnectStart }>(
        { path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}/oauth/connect` },
        { init: { method: "POST", ...(options?.destination ? { body: JSON.stringify(options) } : {}) } }
      ),
    useLocalMcpConnection: ({ serverId }: { serverId: string }, _optional: Record<string, never> = {}) => request<void>({ path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}/oauth/shared` }, { init: { method: "DELETE" } }),
    stopSharedMcpConnection: ({ serverId }: { serverId: string }, _optional: Record<string, never> = {}) => request<void>({ path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}/oauth` }, { init: { method: "DELETE" } }),
    listSharedMcpConnections: ({ serverId }: { serverId: string }, _optional: Record<string, never> = {}) => request<{ available: boolean; connections: { credentialId: string; label: string }[]; current: { credentialId: string; status: string; granted: boolean } | null }>(
      { path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}/oauth/shared` }),
    useSharedMcpConnection: (input: { serverId: string; credentialId: string }) => request<{ connected: boolean }>(
      { path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(input.serverId)}/oauth/shared` }, { init: { method: "POST", body: JSON.stringify({ credentialId: input.credentialId }) } }),
    /** One poll of a device sign-in; the caller owns the loop and waits `retryAfterSeconds`. */
    pollExternalMcpOAuthDevice: ({ serverId }: { serverId: string }, _optional: Record<string, never> = {}) =>
      request<{ status: "pending"; retryAfterSeconds: number } | { status: "connected" }>(
        { path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}/oauth/device/poll` },
        { init: { method: "POST" } }
      ),
  };
}

/** The external MCP server roster, probe, OAuth and tool-approval calls. */
function createExternalMcpApi({ request, workspaceId }: IntegrationsApiDeps) {
  return {
  /** The workspace's configured external MCP servers. Carries env variable NAMES only — there is no
   *  route anywhere that returns a stored env VALUE, by design. */
  listExternalMcpServers: () =>
    request<{ servers: AdminExternalMcpServer[] }>({ path: `/workspaces/${workspaceId}/mcp-servers` }),
  /** Creates or replaces one external MCP server. Omitting `env` PRESERVES the stored credentials
   *  (what an enable/disable toggle sends); passing `""` clears them. `restartRequired` is always
   *  true — federation freezes its tool set at connect, so a saved row lands at the next boot. */
  saveExternalMcpServer: ({ serverId, body }: { serverId: string; body: AdminExternalMcpServerInput }, _optional: Record<string, never> = {}) =>
    request<{ server: AdminExternalMcpServer; restartRequired: boolean }>(
      { path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}` },
      { init: { method: "PUT", body: JSON.stringify(body) } }
    ),
  /** Removes one external MCP server. 404s on an id that was never configured rather than
   *  reporting success, so deleting a typo cannot read as deleting the real server. */
  deleteExternalMcpServer: ({ serverId }: { serverId: string }, _optional: Record<string, never> = {}) =>
    request<ExternalMcpDeleteEnvelope>(
      { path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}` },
      { init: { method: "DELETE" } }
    ),
  /**
   * Connects to one already-saved server RIGHT NOW, lists its tools, describes them, and closes —
   * registering nothing (C-007, outline §3.1 Source A). A live snapshot of what the remote offers,
   * never a stored one: federation re-applies the allowlist against a fresh `tools/list` at connect
   * regardless, so this call cannot un-freeze anything the daemon holds.
   *
   * Also backs `useExternalMcp`'s `testSource` port method, which is what lights up Jini's existing
   * "Test" button (`useSourceConfigList.ts`'s `capabilities.canTest`) for free.
   */
  probeExternalMcpServer: ({ serverId }: { serverId: string }, _optional: Record<string, never> = {}) =>
    request<AdminExternalMcpProbeResult>(
      { path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}/probe` },
      { init: { method: "POST" } }
    ),
  ...createExternalMcpOAuthCalls({ request, workspaceId }),
  /**
   * What the RUNNING agent daemon actually admitted at its last boot, per connection (C-008,
   * outline §3.1 Source B) — the only route that can answer "you ticked 3 tools; the assistant is
   * running with 1." A stopped or unreachable daemon is a 503 (thrown as an `ApiError`), never a
   * silently empty `connections` array — a caller must not read "cannot reach the daemon" as "the
   * daemon is running with nothing admitted".
   */
  getExternalMcpAdmissions: async (): Promise<AdminExternalMcpAdmissionsSnapshot> => {
    const raw = await request<{ connections?: RawAdmissionConnection[]; configFailures?: AdminExternalMcpConfigFailure[] }>(
      { path: `/workspaces/${workspaceId}/mcp-servers/admissions` },
    );
    // Retain the legacy empty-body fallback; request failures (including 503) still propagate.
    return {
      connections: (raw.connections ?? []).map(flattenAdmissionConnection),
      // Not defaulted to `[]` here — see `AdminExternalMcpAdmissionsSnapshot.configFailures`'s own
      // doc on why "absent" and "empty" must stay distinguishable one more hop upstream too.
      ...(raw.configFailures !== undefined ? { configFailures: raw.configFailures } : {}),
    };
  },
  /** Every saved "Always allow" on this site, sorted by server then tool. */
  listExternalMcpToolApprovals: () =>
    request<{ approvals: ExternalMcpToolApprovalDto[] }>({ path: `/workspaces/${workspaceId}/mcp-servers/tool-approvals` }),
  /** Revokes one "Always allow", so that tool asks again. 404s when none is saved. */
  revokeExternalMcpToolApproval: ({ serverId, toolName }: { serverId: string; toolName: string }, _optional: Record<string, never> = {}) =>
    request<{ removed: boolean }>(
      { path: `/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}/tool-approvals/${encodeURIComponent(toolName)}` },
      { init: { method: "DELETE" } }
    ),
  };
}

/** The Agent Plugins list, files and activation calls. */
function createAgentPluginsApi({ request, workspaceId }: IntegrationsApiDeps) {
  return {
  // 2026-09-09 — AGENT_PLUGINS_LIST: the `agent-plugins` screen's read of real installed Agent
  // Plugins (a separate family from listPlugins/setPluginEnabled above — see AgentPluginListRow's doc).
  listAgentPlugins: () => request<{ agentPlugins: AgentPluginListRow[] }>({ path: `/workspaces/${workspaceId}/agent-plugins` }),
  /** AGENT_PLUGIN_FILES (2026-09-13) — `GET /workspaces/:id/agent-plugins/:pluginId/files`: one
   *  installed Agent Plugin's files, switched on or off, behind the Agent Plugins eye button.
   *  Refuses `AGENT_PLUGIN_NOT_FOUND` (404). */
  getAgentPluginFiles: ({ pluginId }: { pluginId: string }, _optional: Record<string, never> = {}) =>
    request<AgentPluginFiles>({ path: `/workspaces/${workspaceId}/agent-plugins/${encodeURIComponent(pluginId)}/files` }),
  /**
   * AGENT_PLUGIN_SET_ENABLED — turns one installed Agent Plugin on or off for this workspace.
   *
   * Returns the SINGLE updated row rather than a `changeSetId`, deliberately unlike
   * `setPluginEnabled` above: that family's route is `executeCommand`-wrapped and its client
   * re-fetches the whole list afterwards, while this one writes one JSON activation record and
   * hands back the row in `listAgentPlugins`' own shape, so the caller replaces it in place with no
   * second GET. See the route's own header for what skipping the gateway costs.
   *
   * `enabled` is validated server-side, not coerced — an omitted or non-boolean value is 400
   * `VALIDATION_ERROR` instead of a silent disable.
   */
  setAgentPluginEnabled: ({ pluginId, enabled }: { pluginId: string; enabled: boolean }, _optional: Record<string, never> = {}) =>
    request<{ agentPlugin: AgentPluginListRow; warnings?: string[] }>({ path: `/workspaces/${workspaceId}/agent-plugins/${encodeURIComponent(pluginId)}` }, { init: {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    } }),
  };
}

/** The admin API calls of the integrations feature, bound to the host's injected collaborators.
 *  @example const integrationsApi = createIntegrationsApi({ request, workspaceId }); */
export function createIntegrationsApi(deps: IntegrationsApiDeps, _optional: Record<string, never> = {}) {
  return { ...createWebhooksApi(deps), ...createExternalMcpApi(deps), ...createAgentPluginsApi(deps) };
}
