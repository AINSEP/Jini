import type { Readable, Writable } from 'node:stream';
import type { StartupStage, StartupTrace } from '@jini-ai/core/contracts/runtime';
import { isNonArrayRecord } from '@jini-ai/core/records';
import { Server, type ServerOptions } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ErrorCode, CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema, type Implementation, type CallToolResult, type ListResourcesResult, type ListToolsResult, type ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpTransportLike } from '../ports.js';
import type { CallProgressExtra } from '../call-progress.js';
import { acceptEncodedDelegatedArguments, adaptSdkTransport, resolveSdkTransport } from './sdk-transport.js';

export type SdkServerInfo = Implementation;
export type SdkServerOptions = ServerOptions;
export type SdkRequestSchemas = {
  listTools: typeof ListToolsRequestSchema;
  callTool: typeof CallToolRequestSchema;
  listResources: typeof ListResourcesRequestSchema;
  readResource: typeof ReadResourceRequestSchema;
};

/** Object-shaped server port. The default adapter translates it to the SDK interface. */
// Method shorthand deliberately keeps parameter checking bivariant under strict TypeScript,
// allowing handlers narrowed to the specific request schema each overload registers.
export interface McpServerLike {
  setRequestHandler(args: { schema: SdkRequestSchemas['listTools']; handler: () => Promise<ListToolsResult> }): void;
  setRequestHandler(args: {
    schema: SdkRequestSchemas['callTool'];
    handler: (
      requiredArgs: { request: { params: { name: string; arguments?: Record<string, unknown> } } },
      optionalArgs?: { extra?: CallProgressExtra },
    ) => Promise<CallToolResult>;
  }): void;
  setRequestHandler(args: { schema: SdkRequestSchemas['listResources']; handler: () => Promise<ListResourcesResult> }): void;
  setRequestHandler(args: {
    schema: SdkRequestSchemas['readResource'];
    handler: (requiredArgs: { request: { params: { uri: string } } }) => Promise<ReadResourceResult>;
  }): void;
  connect(args: { transport: McpTransportLike }): Promise<void>;
  getClientCapabilities?(): ReturnType<Server["getClientCapabilities"]>;
  /** Optional for static embeddings; required when delegated publication is enabled. */
  sendToolListChanged?(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
}

// SDK objects remain behind these adapters; hosts implement the object-shaped ports above.
export function defaultCreateServer({ info, options }: { info: SdkServerInfo; options: SdkServerOptions }, _optional: Record<string, never> = {}): McpServerLike {
  const server = new Server(info, options);
  return {
    setRequestHandler: (({ schema, handler }: {
      schema: Parameters<Server['setRequestHandler']>[0];
      handler: (...args: any[]) => Promise<any>;
    }) => server.setRequestHandler(schema, (request, extra) => handler({ request }, { extra }))) as McpServerLike['setRequestHandler'],
    connect: ({ transport }) => server.connect(acceptEncodedDelegatedArguments({ transport: resolveSdkTransport({ transport }) })),
    getClientCapabilities: () => server.getClientCapabilities(),
    sendToolListChanged: () => server.sendToolListChanged(),
  };
}

export function defaultCreateTransport(_requiredArgs: Record<string, never>, { stdin, stdout, startupTrace }: {
  stdin?: Readable; stdout?: Writable; startupTrace?: StartupTrace | undefined;
} = {}): McpTransportLike {
  const transport = new StdioServerTransport(stdin, stdout);
  if (startupTrace) observeStdioRequests({ transport, trace: startupTrace });
  return adaptSdkTransport({ transport });
}

function requestStage({ message }: { message: unknown }, _optional: Record<string, never> = {}): StartupStage | undefined {
  const frame = { value: message };
  if (!isNonArrayRecord(frame) || !Object.hasOwn(frame.value, 'id')) return undefined;
  if (frame.value.method === 'initialize') return 'mcp.initialize';
  if (frame.value.method === 'tools/list') return 'mcp.first-list';
  return undefined;
}

function observeStdioRequests({ transport, trace }: { transport: StdioServerTransport; trace: StartupTrace }, _optional: Record<string, never> = {}): void {
  const start = transport.start.bind(transport);
  const seen = new Set<StartupStage>();
  // The SDK binds its dispatcher before start. Observe before the stream can deliver a buffered
  // initialize request, without replacing the SDK handler or parsing stdio a second time.
  transport.start = () => {
    const dispatch = transport.onmessage;
    transport.onmessage = (...args) => {
      const stage = requestStage({ message: args[0] });
      if (stage && !seen.has(stage)) {
        seen.add(stage);
        trace({ name: stage, phase: 'point' });
      }
      dispatch?.(...args);
    };
    return start();
  };
}

/** Bind tool verbs to the pinned SDK schemas, retaining the public schema-shaped port. */
export function bindSdkToolHandlers({ server, listTools, callTool }: {
  server: McpServerLike;
  listTools: () => Promise<ListToolsResult>;
  callTool: () => (required: { request: { params: { name: string; arguments?: Record<string, unknown> } } }, optional?: { extra?: CallProgressExtra }) => Promise<CallToolResult>;
}, _optional: Record<string, never> = {}): void {
  server.setRequestHandler({ schema: ListToolsRequestSchema, handler: listTools });
  server.setRequestHandler({ schema: CallToolRequestSchema, handler: callTool() });
}

/** Bind resource verbs only for hosts that advertise resources. */
export function bindSdkResourceHandlers({ server, listResources, readResource }: {
  server: McpServerLike;
  listResources: () => Promise<ListResourcesResult>;
  readResource: () => (required: { request: { params: { uri: string } } }) => Promise<ReadResourceResult>;
}, _optional: Record<string, never> = {}): void {
  server.setRequestHandler({ schema: ListResourcesRequestSchema, handler: listResources });
  server.setRequestHandler({ schema: ReadResourceRequestSchema, handler: readResource() });
}

/**
 * Supply the SDK's numeric code and plain detail. The client adds the protocol prefix.
 * Keep the incident reference in structured error data so clients can read it directly.
 */
export function mcpInternalError(
  { message }: { message: string }, { errorId }: { errorId?: string } = {},
): Error & { code: ErrorCode; data?: { errorId: string } } {
  return Object.assign(new Error(message), {
    code: ErrorCode.InternalError,
    ...(errorId === undefined ? {} : { data: { errorId } }),
  });
}
