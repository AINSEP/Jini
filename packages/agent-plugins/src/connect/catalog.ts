import type { AgentToolSideEffect, DerivedRiskByToolId, AgentToolDefinition } from '@jini-ai/core';
import type { AgentPluginMcpRecord, AgentPluginMcpProjections } from './ports.js';

/** This tool's one-entry catalog, built from host copy (tool id, permission, description and the
 *  pluginId schema text are product vocabulary).
 * @agent-note Second host: pass your own tool id/permission/description bytes; the schema shape is fixed. */
export function agentPluginConnectAgentToolCatalogFor(required: { toolId: string; permission: string; description: string; pluginIdDescription: string }, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [
    {
      name: required.toolId,
      purpose: "Connect an installed Agent Plugin's account via OAuth sign-in or token card.",
      description: `Connect an installed, enabled Agent Plugin's external account through OAuth sign-in, a declared API connection, or a token credential card. ${required.description}
Use when: Signing in or linking an account for an installed Agent Plugin that declares an OAuth MCP server, a token-authenticated MCP server, or a declared API connection, or resuming after a previous waiting-for-sign-in result.
Don't use when: Finding installed plugins or reading setup guidance — use search_agent_plugin_local or load_agent_plugin instead; enabling a disabled plugin — use plugins_set_enabled instead; saving a standalone API key directly — use credential_save or credential_copy_from_project instead.
Arguments: pluginId (required non-empty string) is the ID of an installed, enabled Agent Plugin visible to the current user. Never pass plaintext secrets or tokens in tool arguments.
Returns: { status: "connected", connectionRef? } (connectionRef is included only for a plugin-declared API connection; tokens, URLs, and row IDs are never returned), { status: "waiting-for-sign-in" } if the bounded wait elapses before sign-in finishes (call again once the user completes sign-in), or { status: "not-connected", reason, next? } / not-confirmed details (cancelled, reason, note) when skipped, declined, or cancelled.
Side effects: Idempotently provisions the plugin's external-MCP or declared API-connection row, requests human access approval or destination choice when required, opens a sign-in or token card, and polls until connected, skipped, or timed out.
Fails when: Caller lacks ${required.permission} (or the host's apiConnectionWrite permission for declared API connections); pluginId is invalid, not installed, disabled, has no connectable OAuth/token/API declaration, has multiple pending OAuth/token servers or API connections, changed declarations after approval, or OAuth sign-in start is refused (ToolInputError); or no interactive surface channel is available or an unsupported sign-in grant is returned (Error).
Keywords: connect plugin, plugin sign in, oauth login, "Connect my Supabase plugin account", "Sign in to link this plugin"`,
      sideEffects: "mutates-durable-state",
      authorization: { permission: required.permission },
      inputExample: { pluginId: 'example-plugin' },
      usageNotes: 'Use the ID of an installed Agent Plugin visible to the current user.',
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["pluginId"],
        properties: {
          pluginId: {
            type: "string",
            minLength: 1,
            description: required.pluginIdDescription,
          },
        },
      },
    },
  ];
}

/** @agent-note Second host: key by your own tool id. */
export function agentPluginConnectDerivedRiskFor(required: { toolId: string }, _optional: Record<string, never> = {}): DerivedRiskByToolId {
  return new Map<string, AgentToolSideEffect>([
    [required.toolId, "mutates-durable-state"],
  ]);
}

/** Whether a plugin's row already holds a credential: a finished sign-in, or a saved access token
 *  (`static_env` with the token sealed in `sealedOAuth` — what `agent_plugin_set_access_token`, the
 *  old env var's boot import, and create-site onboarding all write; `sealedEnv` is a stdio row's env
 *  block and never holds it). Such a row needs no sign-in, and a token import must never overwrite it.
 * @agent-note Pass the canonical store's SAME pure projection pair; this check performs no I/O,
 * opens no sealed material and must not replace an existing credential with a fresh grant. */
export function hasStoredAgentPluginCredential(required: { row: Pick<AgentPluginMcpRecord, "authMode" | "sealedOAuth" | "oauthStatus">; projections: AgentPluginMcpProjections }, _optional: Record<string, never> = {}): boolean {
  const { row, projections } = required;
  return projections.oauthStatus(row) === "connected" || projections.hasStaticAccessToken(row);
}

