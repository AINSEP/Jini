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
  description: [
    'Searches the connector registry for MCP servers that can be connected to this workspace.',
    'Returns id, title, publisher, description, transport, URL, auth scheme, required header NAMES (never values) and whether the publisher is verified.',
    'Read-only and safe to repeat. Verified remote connectors are preferred; pass includeCommunity only when the person asked to see unverified ones.',
  ].join(' '),
  sideEffects: 'none',
  authorization: { permission: CONNECTORS_MANAGE_PERMISSION },
  inputExample: { query: 'docs' },
  inputSchema: FIND_CONNECTOR_SCHEMA,
};

const CONNECT_CONNECTOR_TOOL: ConnectorsToolDefinition = {
  name: 'connect_connector',
  description: [
    "Connects exactly one connector: either a listing id from find_connector or a pasted https MCP endpoint URL.",
    'This changes durable state and requires human approval. The approval card shows the publisher, whether it is Verified or Community, and the URL.',
    "Returns { status: 'connected', serverId } when the connection is stored, or { status: 'needs_auth', serverId, authUrl? } when the person still has to sign in or supply credentials. Returns { status: 'disabled', serverId } for a disabled connection.",
  ].join(' '),
  sideEffects: 'mutates-durable-state',
  actorClassRule: 'confirmer-must-equal-own-delegatedBy',
  authorization: { permission: CONNECTORS_MANAGE_PERMISSION },
  metadata: {
    title: 'Connect connector',
    summary: 'Connect one MCP connector to this workspace.',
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
