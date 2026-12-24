/**
 * @file The connector domain's agent-tool catalog.
 *
 * Three tools, matching the things a connector flow does: discover a
 * listing, then install one, then report what is installed. `connect_connector` is the only write and the only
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
Use when: You need to discover available MCP connectors by purpose or registry name, or find a listing ID before installing one.
Don't use when: You already have a connector id or an https MCP endpoint URL ready to connect — use connect_connector instead.
Arguments: query (required non-empty search text or registry name, e.g. "docs" or "acme/docs") and optional includeCommunity (boolean, defaults to false; set true only when the user asked to see unverified community publishers).
Returns: { connectors: [{ id, title, publisher, description, version, transport, url, auth, requiredHeaders, verifiedPublisher, source }], stale? } where requiredHeaders lists header names only, url is a display URL or null, and stale: true indicates stale catalog results. Pass id to connect_connector.
Side effects: Reads the connector catalog, which can refresh its registry cache. The workspace's installed connectors stay as they are.
Fails when: ToolInputError for missing or malformed input. Registry errors include CONNECTOR_REGISTRY_UNAVAILABLE, CONNECTOR_REGISTRY_TIMEOUT, CONNECTOR_REGISTRY_TOO_LARGE, and CONNECTOR_REGISTRY_INVALID_RESPONSE when stale results are unavailable.
Keywords: find connector, search integrations, mcp directory. Example requests: "find a connector for Notion", "search available MCP servers for docs"`,
  sideEffects: 'none',
  authorization: { permission: CONNECTORS_MANAGE_PERMISSION },
  inputExample: { query: 'docs' },
  inputSchema: FIND_CONNECTOR_SCHEMA,
};

const CONNECT_CONNECTOR_TOOL: ConnectorsToolDefinition = {
  name: 'connect_connector',
  purpose: 'Connect one MCP server by registry id or https URL.',
  description: `Connects one MCP connector to this workspace using either a listing id from find_connector or an absolute https MCP endpoint URL.
Use when: You have a connector id from find_connector or a user-supplied https MCP URL and want to connect it to this workspace.
Don't use when: You need to search the registry or look up a connector id first — use find_connector instead.
Arguments: Provide exactly one of id (a listing id returned by find_connector) or url (an absolute HTTPS MCP endpoint URL without embedded credentials).
Returns: { status: "connected", serverId } when stored, { status: "needs_auth", serverId, authUrl? } when sign-in or credentials are needed (authUrl is returned only for HTTPS links without credentials, query parameters, or a fragment. Other links can be sent privately when the host supports it), or { status: "disabled", serverId } when the connection is disabled.
Side effects: Can save or resume a connection and start sign-in. The installer can save an access token supplied by the host. When a new header-authenticated connector still needs a token, the installer returns needs_auth without saving it.
Fails when: ToolInputError for malformed input or when neither or both of id and url are supplied. Connector errors include CONNECTOR_NOT_FOUND for a missing listing or local launch command, CONNECTOR_INVALID_URL for an invalid endpoint, CONNECTOR_APPROVAL_UNAVAILABLE, CONNECTOR_APPROVAL_DECLINED, CONNECTOR_APPROVAL_EXPIRED, CONNECTOR_APPROVAL_ABANDONED, CONNECTOR_APPROVAL_STALE for a changed listing, and CONNECTOR_INSTALL_CANCELLED for cancellation before dispatch. Installation can fail with CONNECTOR_ID_CONFLICT, CONNECTOR_LOCAL_NOT_ALLOWED, CONNECTOR_INVALID_ARGUMENTS, CONNECTOR_UNSUPPORTED_HEADERS, or CONNECTOR_AUTH_MODE_CONFLICT. A host may refuse a URL with CONNECTOR_URL_REFUSED and its own reason, and a failed sign-in reports an OAUTH_* code.`,
  sideEffects: 'mutates-durable-state',
  authorization: { permission: CONNECTORS_MANAGE_PERMISSION },
  metadata: {
    title: 'Connect connector',
    summary: 'Connect one MCP connector to this workspace.',
    search: {
      keywords: 'connect install integration',
      queries: [
        'Connect the docs connector to my workspace.',
        'Add this MCP server URL so I can use it here.',
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  inputExample: { id: 'acme/docs' },
  inputSchema: CONNECT_CONNECTOR_SCHEMA,
};

const LIST_CONNECTORS_TOOL: ConnectorsToolDefinition = {
  name: 'list_connectors',
  purpose: 'List the MCP connectors added to this workspace and whether each one works.',
  description: `Lists the MCP connectors already added to this workspace with each one's current status.
Use when: You need to know which connectors are added, or why a connector's tools are missing or failing.
Don't use when: You want to discover connectors that are not added yet — use find_connector instead.
Arguments: none.
Returns: { connectors: [{ id, title, transport, url, auth, status, reason?, code? }] } where status is "connected", "needs_auth" (a person must sign in), "disabled" (switched off), "offline" (did not answer), "error" (broken; see reason) or "checking" (being tested now). reason and code are present when the installer knows why.
Side effects: none. It reports what is already known and does not test connections.
Fails when: ToolInputError for malformed input, or the installer cannot read the stored connections.
Keywords: list connectors, installed integrations, connector status. Example requests: "which connectors do I have?", "why is the docs connector not working?"`,
  sideEffects: 'none',
  authorization: { permission: CONNECTORS_MANAGE_PERMISSION },
  inputExample: {},
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
};

/**
 * @returns The fixed catalog, find before connect.
 * @complexity O(1).
 */
export function getConnectorsAgentToolCatalog(): ConnectorsToolDefinition[] {
  return [FIND_CONNECTOR_TOOL, CONNECT_CONNECTOR_TOOL, LIST_CONNECTORS_TOOL];
}
