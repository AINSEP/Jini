import { randomBytes } from 'node:crypto';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { TLSSocket } from 'node:tls';
import { readRequestBody } from '@modelcontextprotocol/sdk/server/requestBody.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { formatIncidentCopy, isIncidentId, tryRecordFailureReference, UNAVAILABLE_ERROR_ID, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import manifest from '../../../package.json' with { type: 'json' };
import { bindSdkToolHandlers, defaultCreateServer, mcpInternalError } from './sdk-server.js';
import { adaptSdkTransport } from './sdk-transport.js';
import { parseMcpToolInputSchema, type CallToolResult, type Tool } from './sdk-wire.js';

/** A command surface already owns tool validation, dispatch, and application context. */
export interface McpHttpCommandSurface<Ctx> {
  readonly providerTools: readonly { readonly id: string; readonly description?: string; readonly inputSchema: unknown }[];
  readonly tools?: readonly { readonly name: string; readonly annotations?: Tool['annotations'] }[];
  call(required: { name: string; input?: unknown; signal?: AbortSignal }, options: { context: Ctx }): CallToolResult | Promise<CallToolResult>;
}

export type McpHttpBodyRejection = { reason: 'too_large'; limitBytes: number } | { reason: 'invalid_json' };

export interface McpHttpHandlerOptions<Ctx> {
  /** Resolve trusted app state before MCP handles a POST. Return a Response to deny or challenge it. */
  readonly resolveContext: (request: Request) => Ctx | Response | Promise<Ctx | Response>;
  /** Positive integer POST body limit in bytes. Defaults to 1,000,000. Set it on the Fetch handler that the Node mount wraps. */
  readonly maxRequestBodyBytes?: number;
  /** Answer oversized or malformed POST bodies after caller resolution. Set it on the Fetch handler that the Node mount wraps. */
  readonly rejectRequestBody?: (rejection: McpHttpBodyRejection) => Response | Promise<Response>;
  /** Name advertised in MCP initialize. Defaults to jini-mcp. */
  readonly serverName?: string;
  /** Version advertised in MCP initialize. Defaults to the installed MCP package version. */
  readonly serverVersion?: string;
  /** Receives operator-side diagnostics. Callers get fixed words and the recorded reference only. */
  readonly reporter?: HttpReporter;
}

type HttpReporter = Pick<ErrorReporter, 'record'>;
type HttpFailure = { step: string; operation: string; message: string };
const failures = {
  context: { step: 'Resolve MCP HTTP caller', operation: 'mcp.http.context', message: 'The tool server could not check who is making this request. Try again.' },
  command: { step: 'Run MCP HTTP command', operation: 'mcp.http.call', message: 'The tool could not run this command. Try again.' },
  bodyRejection: { step: 'Reject MCP HTTP request body', operation: 'mcp.http.bodyRejection', message: 'The tool server could not reject this request body. Try again.' },
  transport: { step: 'Handle MCP HTTP connection', operation: 'mcp.http.transport', message: 'The tool server could not handle this connection. Try again.' },
  node: { step: 'Handle MCP Node HTTP connection', operation: 'mcp.http.node', message: 'The tool server could not handle this connection.' },
  close: { step: 'Close MCP HTTP transport', operation: 'mcp.http.close' },
} as const;

function incidentReference({ error, failure, reporter }: { error: unknown; failure: Pick<HttpFailure, 'step' | 'operation'>; reporter: HttpReporter | undefined }): string {
  const { step, operation } = failure;
  const recorded = tryRecordFailureReference({ error, step, operation }, { reporter });
  if (isIncidentId(recorded)) return recorded;
  const reference = orFallbackSync({ work: () => mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') }),
    fallback: UNAVAILABLE_ERROR_ID, step: 'Mint MCP HTTP error reference' });
  // A host without a reporter can still look up the reference, but the fallback log never contains request data.
  orFallbackSync({ work: () => createConsoleLogger({ prefix: '[mcp]' }).warn({ message: formatIncidentCopy({ message: step, reference }) }),
    fallback: undefined, step: 'Log MCP HTTP error reference' });
  return reference;
}

function incidentResponse({ error, failure, reporter }: { error: unknown; failure: HttpFailure; reporter: HttpReporter | undefined }): Response {
  const reference = incidentReference({ error, failure, reporter });
  return new Response(formatIncidentCopy({ message: failure.message, reference }), { status: 500, headers: { 'Cache-Control': 'no-store' } });
}

async function resolveCaller<Ctx>({ request, resolveContext, reporter }: Pick<McpHttpHandlerOptions<Ctx>, 'resolveContext'> & {
  request: Request; reporter: HttpReporter | undefined;
}): Promise<Ctx | Response> {
  try { return await resolveContext(request); }
  catch (error) { return incidentResponse({ error, failure: failures.context, reporter }); }
}

async function callSurface<Ctx>({ surface, context, required, reporter }: {
  surface: McpHttpCommandSurface<Ctx>; context: Ctx; required: Parameters<McpHttpCommandSurface<Ctx>['call']>[0];
  reporter: HttpReporter | undefined;
}): Promise<CallToolResult> {
  try {
    const result = await surface.call(required, { context });
    if (result === undefined) throw new Error('Command surface returned no result.');
    return result;
  } catch (error) {
    const errorId = incidentReference({ error, failure: failures.command, reporter });
    throw mcpInternalError({ message: formatIncidentCopy({ message: failures.command.message, reference: errorId }) }, { errorId });
  }
}

type ParsedRequestBody = { parsedBody: unknown; text: string };

async function parseRequestBody(request: Request, limitBytes: number): Promise<ParsedRequestBody | McpHttpBodyRejection> {
  // A stream failure belongs to the transport reporter. Only a complete body can be invalid JSON.
  const body = await readRequestBody(request, limitBytes);
  if (body.tooLarge) return { reason: 'too_large', limitBytes };
  try {
    return { parsedBody: JSON.parse(body.text) as unknown, text: body.text };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { reason: 'invalid_json' };
  }
}

async function rejectBody({ rejectRequestBody, rejection, reporter }: {
  rejectRequestBody: NonNullable<McpHttpHandlerOptions<unknown>['rejectRequestBody']>;
  rejection: McpHttpBodyRejection; reporter: HttpReporter | undefined;
}): Promise<Response> {
  try {
    const response = await rejectRequestBody(rejection);
    if (response.headers.has('Cache-Control')) return response;
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    return incidentResponse({ error, failure: failures.bodyRejection, reporter });
  }
}

async function servePost<Ctx>({ request, surface, context, tools, info, reporter, maxRequestBodyBytes, body }: {
  request: Request; surface: McpHttpCommandSurface<Ctx>; context: Ctx; tools: Tool[];
  info: { name: string; version: string }; reporter: HttpReporter | undefined;
  maxRequestBodyBytes: number; body: ParsedRequestBody | undefined;
}): Promise<Response> {
  // The Node listener uses the same SDK transport under its Node HTTP wrapper. A fresh transport
  // per POST with no session ID generator is the SDK's stateless mode.
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true, maxRequestBodySize: maxRequestBodyBytes });
  const server = defaultCreateServer({ info, options: { capabilities: { tools: {} } } });
  bindSdkToolHandlers({ server, listTools: async () => ({ tools }), callTool: () => ({ request: sdkRequest }, { extra } = {}) => {
    const { name, arguments: input } = sdkRequest.params;
    const signal = extra?.signal === undefined ? request.signal : AbortSignal.any([request.signal, extra.signal]);
    return callSurface({ surface, context, required: { name, input, signal }, reporter });
  } });
  try {
    await server.connect({ transport: adaptSdkTransport({ transport }) });
    const response = await transport.handleRequest(request, body);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } finally {
    // Cleanup must not replace the original response or the incident already being handled.
    await orFallback({ work: () => transport.close(), fallback: undefined, step: failures.close.step },
      { observe: ({ error }) => { incidentReference({ error, failure: failures.close, reporter }); } });
  }
}

/** Adapt a command surface to stateless Streamable HTTP without opening a listener. */
export function createMcpHttpHandler<Ctx>(surface: McpHttpCommandSurface<Ctx>, {
  resolveContext, reporter, serverName = 'jini-mcp', serverVersion = manifest.version,
  maxRequestBodyBytes = 1_000_000, rejectRequestBody,
}: McpHttpHandlerOptions<Ctx>): (request: Request) => Promise<Response> {
  if (!Number.isInteger(maxRequestBodyBytes) || maxRequestBodyBytes <= 0) {
    throw new RangeError(`maxRequestBodyBytes must be a positive integer, got ${String(maxRequestBodyBytes)}`);
  }
  const info = { name: serverName, version: serverVersion };
  const annotationsByName = new Map(surface.tools?.map(({ name, annotations }) => [name, annotations]));
  const tools = surface.providerTools.map(({ id, description, inputSchema }) => {
    const annotations = annotationsByName.get(id);
    return { name: id, ...(description === undefined ? {} : { description }),
      inputSchema: parseMcpToolInputSchema({ toolId: id, inputSchema }), ...(annotations === undefined ? {} : { annotations }) };
  });
  return async request => {
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST', 'Cache-Control': 'no-store' } });
    const context = await resolveCaller({ request, resolveContext, reporter });
    if (context instanceof Response) return context;
    try {
      let body: ParsedRequestBody | undefined;
      if (rejectRequestBody !== undefined) {
        const result = await parseRequestBody(request, maxRequestBodyBytes);
        if ('reason' in result) return await rejectBody({ rejectRequestBody, rejection: result, reporter });
        body = result;
      }
      return await servePost({ request, surface, context, tools, info, reporter, maxRequestBodyBytes, body });
    } catch (error) { return incidentResponse({ error, failure: failures.transport, reporter }); }
  };
}

function nodeHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    for (const item of typeof value === 'string' ? [value] : value ?? []) headers.append(name, item);
  }
  return headers;
}

function nodeRequest(req: IncomingMessage, signal: AbortSignal, boundPostBuffer: boolean): Request {
  const headers = nodeHeaders(req);
  const protocol = req.socket instanceof TLSSocket ? 'https' : 'http';
  const origin = new URL(`${protocol}://${headers.get('host') ?? 'localhost'}`).origin;
  const method = req.method ?? 'GET';
  const path = req.url ?? '/';
  const init: RequestInit & { duplex?: 'half' } = { method, headers, signal };
  if (method !== 'GET' && method !== 'HEAD') {
    // The Node high-water mark is in bytes. The default Web strategy counts chunks,
    // which can queue far more upload data than the bounded listener expects.
    const streamOptions = boundPostBuffer && method === 'POST'
      ? { strategy: { highWaterMark: req.readableHighWaterMark, size: (chunk: Uint8Array) => chunk.byteLength } }
      : undefined;
    init.body = Readable.toWeb(req, streamOptions) as ReadableStream<Uint8Array>;
    init.duplex = 'half';
  }
  return new Request(origin + (path.startsWith('/') ? path : `/${path}`), init);
}

function isClientAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted && (error === signal.reason || (error instanceof Error && error.name === 'AbortError'));
}

function handleNodeFailure(res: ServerResponse, error: unknown, reporter: HttpReporter | undefined, signal: AbortSignal): void {
  if (isClientAbort(error, signal)) return;
  const reference = incidentReference({ error, failure: failures.node, reporter });
  if (res.destroyed) return;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(500, { 'Cache-Control': 'no-store' });
  res.end(formatIncidentCopy({ message: failures.node.message, reference }));
}

export interface NodeMcpHttpHandlerOptions extends Pick<McpHttpHandlerOptions<unknown>, 'reporter'> {
  /** Opt in to bounded JSON POST validation at the listener. Mount after Node-level auth. */
  readonly bodyLimit?: number;
  /** Format a listener-level malformed or oversized refusal. */
  readonly rejectRequestBody?: McpHttpHandlerOptions<unknown>['rejectRequestBody'];
}

function defaultNodeBodyRejection(rejection: McpHttpBodyRejection): Response {
  return Response.json(rejection, { status: rejection.reason === 'too_large' ? 413 : 400 });
}

async function drainRejectedBody(body: Request['body']): Promise<void> {
  if (body === null) return;
  const reader = body.getReader();
  // Finish ordinary uploads before closing the response. Bound the discard work for
  // uploads that keep streaming, and release the reader without destroying the socket.
  let remaining = 8 * 1024 * 1024;
  const timer = setTimeout(() => reader.releaseLock(), 2_000);
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) return;
      remaining -= value.byteLength;
    }
  } catch {
    // The drain deadline or a disconnected peer can interrupt a pending read.
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

async function handleNodeRequest(
  request: Request, handler: (request: Request) => Response | Promise<Response>, options: NodeMcpHttpHandlerOptions,
  res: ServerResponse, signal: AbortSignal,
): Promise<Response> {
  const { bodyLimit, reporter, rejectRequestBody = defaultNodeBodyRejection } = options;
  // Without an explicit limit, keep the original stream and let the Fetch handler apply its own policy.
  if (bodyLimit === undefined || request.method !== 'POST') return handler(request);
  const parsed = await parseRequestBody(request, bodyLimit);
  if ('reason' in parsed) {
    if (parsed.reason === 'too_large') {
      await drainRejectedBody(request.body);
      res.setHeader('Connection', 'close');
    }
    return rejectBody({ rejectRequestBody, rejection: parsed, reporter });
  }
  const headers = new Headers(request.headers);
  // The replay body is UTF-8 text. Its encoded length can differ from incoming framing.
  headers.delete('transfer-encoding');
  headers.set('content-length', String(Buffer.byteLength(parsed.text)));
  // Follow the listener's signal directly. Request signals follow their sources weakly,
  // so the intermediate Request may be collected while the handler is still running.
  return handler(new Request(request, { method: 'POST', body: parsed.text, headers, signal }));
}

function closeAfterUnreadPost(req: IncomingMessage, res: ServerResponse, bodyLimit: number | undefined): void {
  // An early refusal can leave upload bytes unread, so this connection cannot be reused.
  if (bodyLimit !== undefined && req.method === 'POST' && !req.readableEnded) res.setHeader('Connection', 'close');
}

/** Mount the Fetch MCP handler in a native Node HTTP server. The host still owns routing and auth. */
export function createNodeMcpHttpHandler(handler: (request: Request) => Response | Promise<Response>,
  options: NodeMcpHttpHandlerOptions = {},
): RequestListener {
  const { bodyLimit, reporter } = options;
  if (bodyLimit !== undefined && (!Number.isSafeInteger(bodyLimit) || bodyLimit <= 0)) {
    throw new RangeError('bodyLimit must be a positive safe integer.');
  }
  return async (req, res) => {
    const abort = new AbortController();
    const close = () => { if (!res.writableFinished) abort.abort(); };
    res.once('close', close);
    try {
      const response = await handleNodeRequest(nodeRequest(req, abort.signal, bodyLimit !== undefined), handler, options, res, abort.signal);
      if (res.destroyed) return;
      res.statusCode = response.status;
      response.headers.forEach((value, name) => { if (name !== 'set-cookie') res.setHeader(name, value); });
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) res.setHeader('set-cookie', cookies);
      closeAfterUnreadPost(req, res, bodyLimit);
      if (response.body === null) res.end();
      else await pipeline(Readable.fromWeb(response.body as NodeReadableStream), res, { signal: abort.signal });
    } catch (error) {
      handleNodeFailure(res, error, reporter, abort.signal);
    } finally {
      res.off('close', close);
    }
  };
}
