import { expect, it, vi } from 'vitest';
import type { PluginCredentialCard } from '@jini-ai/core/contracts/credentials';
import { agentPluginConnectAgentToolCatalogFor, agentPluginConnectDerivedRiskFor, hasStoredAgentPluginCredential, loadAgentPluginConnectionStatuses } from '../index.js';
import { projections, row, sealed } from './mcp-fixture.js';

const oauthCard: PluginCredentialCard = { providerId: 'oauth', label: 'Example', category: 'general', baseUrl: 'https://example.test', title: 'Sign in', saveKind: 'oauth' };
it('combines token, OAuth and API statuses without assigning badges to unrelated rows or API-key cards', async () => {
  type Reads = NonNullable<Parameters<typeof loadAgentPluginConnectionStatuses>[0]['apiConnections']>;
  const rows = [
    row({ provisionedByPluginId: 'sync' }),
    row({ provisionedByPluginId: 'sync', oauthStatus: 'pending' }),
    row({ provisionedByPluginId: 'token', authMode: 'static_env', oauthStatus: null }),
    row({ provisionedByPluginId: null }),
    row({ provisionedByPluginId: 'local', authMode: 'none', sealedOAuth: null }),
    row({ provisionedByPluginId: 'mixed', oauthStatus: 'pending' }),
    row({ provisionedByPluginId: 'mixed', oauthStatus: 'disconnected' }),
  ];
  const connections = [{ pluginId: 'sync' }, { pluginId: 'api' }, { pluginId: 'revoked' }];
  const apiConnections = {
    listConnections: vi.fn<Reads['listConnections']>(async () => connections),
    statusOf: vi.fn<Reads['statusOf']>(async ({ connection }) => {
      switch (connection.pluginId) {
        case 'sync': return { status: 'reconnect-required' };
        case 'api': return { status: 'connected' };
        case 'revoked': return { status: 'revocation-pending' };
        default: throw new Error('unlisted connection');
      }
    }),
  };
  const listByWorkspaceId = vi.fn(async () => rows);
  const loadCards = vi.fn(async (): Promise<readonly PluginCredentialCard[]> => [
    { ...oauthCard, pluginId: 'token' }, { ...oauthCard, pluginId: 'never' },
    { ...oauthCard, pluginId: 'keys', saveKind: 'api' }, oauthCard,
  ]);
  expect(await loadAgentPluginConnectionStatuses({ workspaceId: 'studio', mcp: { listByWorkspaceId }, loadCards, apiConnections, projections })).toEqual(new Map([
    ['sync', 'needs_reauth'], ['token', 'connected'], ['mixed', 'pending'], ['api', 'connected'], ['revoked', 'needs_reauth'], ['never', 'disconnected'],
  ]));
  expect(listByWorkspaceId.mock.calls).toEqual([['studio']]);
  expect(loadCards.mock.calls).toEqual([['studio']]);
  expect(apiConnections.listConnections.mock.calls).toEqual([[{}]]);
  expect(apiConnections.statusOf.mock.calls).toEqual(connections.map(connection => [{ connection }]));
});

it('returns only the disconnected OAuth badge when optional hosts are absent', async () => {
  const mcp = { listByWorkspaceId: async () => [row({ oauthStatus: 'disconnected' })] };
  expect(await loadAgentPluginConnectionStatuses({ workspaceId: 'studio', mcp, projections })).toEqual(new Map([['sync', 'disconnected']]));
});

it('publishes an exact one-input catalog with host-owned identity and durable-write risk', () => {
  const toolId = 'studio_connect';
  expect(agentPluginConnectAgentToolCatalogFor({ toolId, permission: 'studio.connections.manage', description: 'Connect an account', pluginIdDescription: 'Choose an installed plugin' })).toEqual([{
    name: toolId,
    purpose: "Connect an installed Agent Plugin's account.",
    description: `Connect an installed, enabled Agent Plugin's account through OAuth, a declared API connection, or a token card. Connect an account
Use when: The user wants to link an installed Agent Plugin with a supported connection, or has finished signing in after waiting-for-sign-in.
Don't use when: You are locating a plugin or reading setup instructions (search_agent_plugin_local or load_agent_plugin), enabling a disabled Agent Plugin (plugins_set_enabled with family "agent-plugin"), saving a standalone key (credential_save), or reusing an existing project key (credential_copy_from_project).
Arguments: Supply pluginId, a non-empty ID of an installed, enabled Agent Plugin. Enter any credentials only in the human sign-in or token form.
Returns: status is "connected", "waiting-for-sign-in", or "not-connected". A declared API connection can include connectionRef when connected or waiting. A saved token can include next. A not-connected result can include reason, message, next, cancelled, or note, depending on the route. A declined post-sign-in access review can return not-connected even though the sign-in was saved.
Side effects: Depending on the connection, may provision MCP or API connection records, open a sign-in or token card, wait for sign-in, ask the workspace owner to choose a destination, or review and grant tool access.
Fails when: ForbiddenError if the caller lacks studio.connections.manage, or also lacks the host's API connection write permission on the API route. ToolInputError for an absent or disabled plugin, missing or ambiguous connection declarations, failed provisioning or a recognized OAuth refusal, a missing token-card adapter, or changes that invalidate access approval. Error if OAuth support or the interactive sign-in channel is missing, or if the hosted MCP sign-in returns an unsupported grant.`,
    sideEffects: 'mutates-durable-state', authorization: { permission: 'studio.connections.manage' },
    inputExample: { pluginId: 'example-plugin' }, usageNotes: 'Use the ID of an installed Agent Plugin visible to the current user.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['pluginId'], properties: {
      pluginId: { type: 'string', minLength: 1, description: 'Choose an installed plugin' },
    } },
  }]);
  expect(agentPluginConnectDerivedRiskFor({ toolId })).toEqual(new Map([['studio_connect', 'mutates-durable-state']]));
});

it.each([
  { label: 'finished OAuth', changes: { authMode: 'oauth', oauthStatus: 'connected' }, stored: true },
  { label: 'saved token', changes: { authMode: 'static_env', oauthStatus: null }, stored: true },
  { label: 'stdio environment only', changes: { authMode: 'none', oauthStatus: null, sealedOAuth: null, sealedEnv: sealed }, stored: false },
  { label: 'pending OAuth', changes: { authMode: 'oauth', oauthStatus: 'pending' }, stored: false },
])('treats $label as stored sign-in only when usable', ({ changes, stored }) => {
  expect(hasStoredAgentPluginCredential({ row: row(changes), projections })).toBe(stored);
});
