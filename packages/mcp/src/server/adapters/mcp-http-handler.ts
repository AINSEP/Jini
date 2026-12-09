import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { bindSdkToolHandlers, defaultCreateServer, mcpInternalError } from './sdk-server.js';
import { adaptSdkTransport } from './sdk-transport.js';
import { parseMcpToolInputSchema, type CallToolResult, type Tool } from './sdk-wire.js';

/** A command surface already owns tool validation, dispatch, and application context. */
export interface McpHttpCommandSurface<Ctx> {
  readonly providerTools: readonly { readonly id: string; readonly description?: string; readonly inputSchema: unknown }[];
  readonly tools?: readonly { readonly name: string; readonly annotations?: Tool['annotations'] }[];
  call(required: { name: string; input?: unknown; signal?: AbortSignal }, options: { context: Ctx }): CallToolResult | Promise<CallToolResult>;
}

export interface McpHttpHandlerOptions<Ctx> {
  /** Resolve trusted app state before MCP handles a POST. Return a Response to deny or challenge it. */
  readonly resolveContext: (request: Request) => Ctx | Response | Promise<Ctx | Response>;
}

const INTERNAL_FAILURE = 'The tool server could not complete this request. Try again.';

async function callSurface<Ctx>({ surface, context, required }: {
  surface: McpHttpCommandSurface<Ctx>; context: Ctx; required: Parameters<McpHttpCommandSurface<Ctx>['call']>[0];
}): Promise<CallToolResult> {
  const result = await orFallback({ work: () => surface.call(required, { context }), fallback: undefined, step: 'Call HTTP command surface' });
  if (result === undefined) throw mcpInternalError({ message: INTERNAL_FAILURE });
  return result;
}

async function servePost<Ctx>({ request, surface, context, tools }: {
  request: Request; surface: McpHttpCommandSurface<Ctx>; context: Ctx; tools: Tool[];
}): Promise<Response> {
  // The Node listener uses the same SDK transport under its Node HTTP wrapper. A fresh transport
  // per POST with no session ID generator is the SDK's stateless mode.
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true, maxRequestBodySize: 1_000_000 });
  const server = defaultCreateServer({ info: { name: 'jini-mcp', version: '0.0.0' }, options: { capabilities: { tools: {} } } });
  bindSdkToolHandlers({ server, listTools: async () => ({ tools }), callTool: () => ({ request: sdkRequest }, { extra } = {}) => {
    const { name, arguments: input } = sdkRequest.params;
    const signal = extra?.signal === undefined ? request.signal : AbortSignal.any([request.signal, extra.signal]);
    return callSurface({ surface, context, required: { name, input, signal } });
  } });
  try {
    await server.connect({ transport: adaptSdkTransport({ transport }) });
    const response = await transport.handleRequest(request);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } finally {
    await transport.close();
  }
}

/** Adapt a command surface to stateless Streamable HTTP without opening a listener. */
export function createMcpHttpHandler<Ctx>(surface: McpHttpCommandSurface<Ctx>, { resolveContext }: McpHttpHandlerOptions<Ctx>): (request: Request) => Promise<Response> {
  const annotationsByName = new Map(surface.tools?.map(({ name, annotations }) => [name, annotations]));
  const tools = surface.providerTools.map(({ id, description, inputSchema }) => {
    const annotations = annotationsByName.get(id);
    return { name: id, ...(description === undefined ? {} : { description }),
      inputSchema: parseMcpToolInputSchema({ toolId: id, inputSchema }), ...(annotations === undefined ? {} : { annotations }) };
  });
  return async request => {
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST', 'Cache-Control': 'no-store' } });
    return orFallback({ work: async () => {
      const context = await resolveContext(request);
      if (context instanceof Response) return context;
      return await servePost({ request, surface, context, tools });
    }, fallback: new Response(INTERNAL_FAILURE, { status: 500, headers: { 'Cache-Control': 'no-store' } }), step: 'Serve MCP HTTP command POST' });
  };
}
