/**
 * @module @jini-ai/mcp/server/resource-protocol
 *
 * The pure, SDK-connection-free half of the MCP *resource* surface —
 * mirrors `./tool-protocol.js` for `resources/list` and `resources/read`.
 * A resource is read-only, addressed by a static `uri` with no arguments,
 * and returns text content; `./tool-server.js` is the thin layer that wires
 * this to a real `Server`'s `ListResourcesRequestSchema`/
 * `ReadResourceRequestSchema` handlers, exactly as `tool-protocol.js` is
 * wired to `ListToolsRequestSchema`/`CallToolRequestSchema`.
 */
import { ToolInputError } from '@jini-ai/core';
import { ClientFacingError, statusForError } from '@jini-ai/core/contracts/server';
import { RouteRefusalError } from '@jini-ai/core/errors/route-refusal';
import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { mcpFailureReference } from './tool-protocol.js';
import { mcpInternalError } from './adapters/sdk-server.js';
import type { ReadResourceResult, Resource } from './adapters/sdk-wire.js';
import type { McpToolContext } from './tool-protocol.js';

/** What one resource's `read` returns before this module wraps it into the MCP wire shape. */
export interface McpResourceReadResult {
  readonly text: string;
  /** Overrides the resource def's own `mimeType` for this particular read. Rarely needed — most resources have a fixed content type. */
  readonly mimeType?: string;
}

/**
 * One read-only MCP resource a `createMcpToolServer` caller registers. `uri` must be unique within
 * a given resource list (`buildResourceIndex` throws otherwise, mirroring `buildToolIndex`'s
 * duplicate-name guard). Unlike a tool, a resource takes no caller-supplied arguments — it is
 * addressed purely by its static `uri`.
 */
export interface McpResourceDef {
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
  readonly read: (requiredArgs: { ctx: McpToolContext }) => Promise<McpResourceReadResult> | McpResourceReadResult;
}

/** Projects a resource list into the `Resource[]` shape `resources/list` returns. */
export function resourcesToList({ resources }: { resources: readonly McpResourceDef[] }): Resource[] {
  return resources.map((resource) => ({
    uri: resource.uri,
    name: resource.name,
    ...(resource.description !== undefined ? { description: resource.description } : {}),
    ...(resource.mimeType !== undefined ? { mimeType: resource.mimeType } : {}),
  }));
}

/** Builds a uri -> def lookup, throwing if two resources in `resources` share a uri (a caller-configuration bug, surfaced eagerly at server-construction time rather than letting the second registration shadow the first). */
export function buildResourceIndex({ resources }: { resources: readonly McpResourceDef[] }): Map<string, McpResourceDef> {
  const index = new Map<string, McpResourceDef>();
  for (const resource of resources) {
    if (index.has(resource.uri)) {
      throw new Error(`createMcpToolServer: duplicate resource uri "${resource.uri}"`);
    }
    index.set(resource.uri, resource);
  }
  return index;
}

/**
 * `resources/read` dispatch: looks up `uri` in `resources` and runs its `read`. Unlike
 * {@link import('./tool-protocol.js').handleToolCall}, a failure here *throws* rather than
 * returning an `{isError:true}` result — MCP resources have no such protocol-level "soft failure"
 * content shape; an unknown uri or a read failure is meant to surface as a JSON-RPC error response,
 * matching both the MCP spec's `resources/read` contract and the OD origin's own
 * `ReadResourceRequestSchema` handler (which likewise just threw a plain `Error` on an unrecognized
 * uri). A reader outage is recorded and returned with fixed words and its reference.
 */
export async function handleResourceRead(
  { uri, resources, ctx }: { uri: string; resources: ReadonlyMap<string, McpResourceDef>; ctx: McpToolContext },
): Promise<ReadResourceResult> {
  const resource = resources.get(uri);
  if (resource === undefined) {
    throw new Error(`unsupported resource URI: ${uri}`);
  }
  try {
    const result = await resource.read({ ctx });
    // Reader-provided content can be lazy. Extract it while this boundary still owns the fault.
    const mimeType = result.mimeType ?? resource.mimeType;
    return { contents: [{ uri, text: result.text, ...(mimeType !== undefined ? { mimeType } : {}) }] };
  } catch (err) {
    if (err instanceof ToolInputError || err instanceof RouteRefusalError) throw err;
    if (err instanceof ClientFacingError && statusForError({ error: err.apiError }) < 500) throw err;
    const errorId = mcpFailureReference({ error: err, step: 'Read MCP resource', operation: 'mcp.resource.read', ctx });
    const message = errorId === UNAVAILABLE_ERROR_ID
      ? 'The resource could not be read.'
      : `The resource could not be read. Share the error reference with support. (error ${errorId})`;
    throw mcpInternalError({ message }, errorId === UNAVAILABLE_ERROR_ID ? {} : { errorId });
  }
}
