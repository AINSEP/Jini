/**
 * @file The connector domain's agent-tool catalog.
 *
 * Two tools, matching the two things a connector flow does: discover a
 * listing, then install one. `connect_connector` is the only write and the only
 * tool that needs a human approval; its preview is built by
 * `./approval.ts`, which resolves the listing so the person sees the publisher,
 * trust mark and URL rather than an opaque id.
 */

import type { AgentToolDefinition as SharedAgentToolDefinition } from '@jini-ai/core';

/** The same management permission the host's MCP settings routes gate on. */
export const CONNECTORS_MANAGE_PERMISSION = 'admin.integrations.manage';

export type ConnectorsToolDefinition = SharedAgentToolDefinition & {
  inputSchema: Readonly<Record<string, unknown>>;
};

const FIND_CONNECTOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['query'],
  properties: {
    query: {
      type: 'string',
      minLength: 1,
      description: 'What the connector is for or its registry name, e.g. "docs" or "acme/docs".',
    },
    includeCommunity: {
      type: 'boolean',
      description: 'Also return publishers that are not verified. Defaults to false; community rows stay marked unverified.',
    },
  },
} as const;

const CONNECT_CONNECTOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 1, description: "A listing id returned by find_connector." },
    url: { type: 'string', minLength: 1, description: 'An absolute https MCP endpoint to connect instead of a catalog id.' },
  },
  oneOf: [{ required: ['id'] }, { required: ['url'] }],
} as const;

const FIND_CONNECTOR_TOOL: ConnectorsToolDefinition = {
  name: 'find_connector',
  purpose: 'Search the connector registry for MCP servers available to connect to this workspace.',
  description: `Searches the connector registry for MCP servers that can be connected to this workspace.
Use when: You need to discover available MCP connectors by purpose or registry name, or look up a listing id before installing one.
Don't use when: You already have a connector id or an https MCP endpoint URL ready to connect — use connect_connector instead.
Arguments: query (required non-empty search text or registry name, e.g. "docs" or "acme/docs") and optional includeCommunity (boolean, defaults to false; set true only when the user asked to see unverified community publishers).
Returns: { connectors: [{ id, title, publisher, description, version, transport, url, auth, requiredHeaders, verifiedPublisher, source }], stale? } where requiredHeaders lists header names only (never values) and stale is true only when served from cache. Pass id to connect_connector.
Side effects: None; read-only and safe to repeat.
Fails when: Input is not an object or query is missing or blank (ToolInputError), or the registry lookup fails (ConnectorError: CONNECTOR_REGISTRY_UNAVAILABLE, CONNECTOR_REGISTRY_TIMEOUT, CONNECTOR_REGISTRY_TOO_LARGE, CONNECTOR_REGISTRY_INVALID_RESPONSE, CONNECTOR_CACHE_READ_FAILED, CONNECTOR_LIST_FAILED).
Keywords: find connector, search integrations, mcp directory. Example requests: "find a connector for Notion", "search available MCP servers for docs"`,
  sideEffects: 'none',
  authorization: { permission: CONNECTORS_MANAGE_PERMISSION },
  inputExample: { query: 'docs' },
  inputSchema: FIND_CONNECTOR_SCHEMA,
};

const CONNECT_CONNECTOR_TOOL: ConnectorsToolDefinition = {
  name: 'connect_connector',
  purpose: 'Connect one MCP server by registry id or https URL after human confirmation.',
  description: `Connects one MCP connector to this workspace using either a listing id from find_connector or an absolute https MCP endpoint URL, gated by human confirmation.
Use when: You have a connector id from find_connector or a user-supplied https MCP URL and want to connect it to this workspace.
Don't use when: You need to search the registry or look up a connector id first — use find_connector instead.
Arguments: Provide exactly one of id (a listing id returned by find_connector) or url (an absolute https MCP endpoint URL); supplying both or neither is rejected.
Returns: { status: "connected", serverId } when stored, { status: "needs_auth", serverId, authUrl? } when the user still needs to sign in or add credentials (parameterized sign-in URLs are delivered privately via the host UI instead of returned in authUrl), or { status: "disabled", serverId } when the connection is disabled.
Side effects: Persists a connector configuration in durable workspace state after showing a human approval card with publisher, Verified/Community trust status, and URL. Does not store credentials directly.
Fails when: Input supplies neither or both of id and url (ToolInputError), the listing is missing (ConnectorError CONNECTOR_NOT_FOUND), the URL is invalid (CONNECTOR_INVALID_URL), confirmation cannot run or is not granted (CONNECTOR_APPROVAL_UNAVAILABLE, CONNECTOR_APPROVAL_DECLINED, CONNECTOR_APPROVAL_EXPIRED, CONNECTOR_APPROVAL_ABANDONED), the listing changed mid-approval (CONNECTOR_APPROVAL_STALE), the call is aborted (CONNECTOR_INSTALL_CANCELLED), or installation fails (CONNECTOR_CONNECT_FAILED, CONNECTOR_ID_CONFLICT, CONNECTOR_LOCAL_NOT_ALLOWED, CONNECTOR_UNSUPPORTED_HEADERS, CONNECTOR_AUTH_MODE_CONFLICT).`,
  sideEffects: 'mutates-durable-state',
  actorClassRule: 'confirmer-must-equal-own-delegatedBy',
  authorization: { permission: CONNECTORS_MANAGE_PERMISSION },
  metadata: {
    title: 'Connect connector',
    summary: 'Connect one MCP connector to this workspace.',
    search: {
      keywords: 'connect integration install mcp server add connector',
      queries: [
        'Connect the docs connector to my workspace.',
        'Add this MCP server URL so I can use it here.',
      ],
    },
    approval: { class: 'edit', confirmation: 'policy' },
  },
  inputExample: { id: 'acme/docs' },
  inputSchema: CONNECT_CONNECTOR_SCHEMA,
};

/**
 * @returns The fixed catalog, find before connect.
 * @complexity O(1).
 */
export function getConnectorsAgentToolCatalog(): ConnectorsToolDefinition[] {
  return [FIND_CONNECTOR_TOOL, CONNECT_CONNECTOR_TOOL];
}
