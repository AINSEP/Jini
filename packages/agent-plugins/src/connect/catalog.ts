import type { AgentToolSideEffect, DerivedRiskByToolId, AgentToolDefinition } from '@jini-ai/core';
import type { AgentPluginMcpRecord, AgentPluginMcpProjections } from './ports.js';

/** This tool's one-entry catalog, built from host copy (tool id, permission, description and the
 *  pluginId schema text are product vocabulary).
 * @agent-note Second host: pass your own tool id/permission/description bytes; the schema shape is fixed. */
export function agentPluginConnectAgentToolCatalogFor(required: { toolId: string; permission: string; description: string; pluginIdDescription: string }, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [
    {
      name: required.toolId,
      purpose: "Connect an installed Agent Plugin's account.",
      description: `Connect an installed, enabled Agent Plugin's account through OAuth, a declared API connection, or a token card. ${required.description}
Use when: The user wants to link an installed Agent Plugin with a supported connection, or has finished signing in after waiting-for-sign-in.
Don't use when: You are locating a plugin or reading setup instructions (search_agent_plugin_local or load_agent_plugin), enabling a disabled Agent Plugin (plugins_set_enabled with family "agent-plugin"), saving a standalone key (credential_save), or reusing an existing project key (credential_copy_from_project).
Arguments: Supply pluginId, a non-empty ID of an installed, enabled Agent Plugin. Enter any credentials only in the human sign-in or token form.
Returns: status is "connected", "waiting-for-sign-in", or "not-connected". A declared API connection can include connectionRef when connected or waiting. A saved token can include next. A not-connected result can include reason, message, next, cancelled, or note, depending on the route. A declined post-sign-in access review can return not-connected even though the sign-in was saved.
Side effects: Depending on the connection, may provision MCP or API connection records, open a sign-in or token card, wait for sign-in, ask the workspace owner to choose a destination, or review and grant tool access.
Fails when: ForbiddenError if the caller lacks ${required.permission}, or also lacks the host's API connection write permission on the API route. ToolInputError for an absent or disabled plugin, missing or ambiguous connection declarations, failed provisioning or a recognized OAuth refusal, a missing token-card adapter, or changes that invalidate access approval. Error if OAuth support or the interactive sign-in channel is missing, or if the hosted MCP sign-in returns an unsupported grant.`,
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

