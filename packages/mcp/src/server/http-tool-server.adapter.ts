/** SDK Streamable HTTP adapter for the existing tool host. Capabilities remain in host memory. */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type IncomingMessage, type ServerResponse, type Server as HttpServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { recordFailureReference } from '@jini-ai/core/errors/reporter';
import { afterSettled, observeTrackerReturn, observed, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { CancelledNotificationSchema, ErrorCode, JSONRPCRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { adaptSdkTransport } from './adapters/sdk-transport.js';
import { createMcpToolServer, type McpToolServerRequiredArgs, type McpToolServerOptions } from './tool-server.js';

export interface McpHttpToolServerOptions extends Pick<McpToolServerOptions, 'resources' | 'instructions' | 'fetchImpl' | 'authHeaders' | 'delegatedTools' | 'resultPaging' | 'diagnosticToolIds' | 'messageRelay' | 'reporter'> {
  /** One SDK session per run listener; desktop remains stateless by default. */
  readonly sessionMode?: boolean;
  readonly exactLoopbackHost?: boolean;
  /** Value-free diagnostics. Never receives headers, bodies, tool arguments or credentials. */
  readonly warn?: (message: string) => void;
  /** Native listener seam for embeddings and wire-level lifecycle tests. */
  readonly createHttpServer?: (listener: (request: IncomingMessage, response: ServerResponse) => void) => HttpServer;
}
export interface McpHttpToolServerHandle {
  readonly url: string;
  readonly token: string;
  /** Stop admission and drain accepted work; no idle timer interrupts handlers. */
  close(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
}
/** Embeddings must gate CLI HTTP on retained-session support rather than a protocol probe. */
export const MCP_HTTP_SESSION_MODE_SUPPORTED = true;
const MAX_BODY_BYTES = 1_000_000;
const MAX_REQUESTS = 16;

/** Constant-time credential comparison after a length check. O(credential bytes). */
function authorized({ request, token }: { request: IncomingMessage; token: string }, _options = {}): boolean {
  const actual = Buffer.from(request.headers.authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Read at most one bounded JSON document. The receive deadline ends before tool execution.
 * Returns HTTP status on invalid/oversized input, without interpreting MCP messages. O(body bytes).
 */
async function readBody({ request }: { request: IncomingMessage }, _options = {}): Promise<{ body: unknown } | { status: number }> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_BODY_BYTES) return { status: 413 };
    chunks.push(buffer);
  }
  try { return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; }
  catch { return { status: 400 }; }
}

type McpHost = ReturnType<typeof createMcpToolServer>;

/** Shared listener state for the request helpers below; one per started server. */
interface HttpServerState {
  readonly host: McpHost;
  readonly token: string;
  readonly options: McpHttpToolServerOptions;
  readonly pending: Set<Promise<void>>;
  readonly sessionTransport: StreamableHTTPServerTransport | undefined;
  sessionConnection: Promise<void> | undefined;
  closing: Promise<void> | undefined;
  stopped: boolean;
  retry: ReturnType<typeof setTimeout> | undefined;
}

function hostRejected(state: HttpServerState, request: IncomingMessage): boolean {
  return !!state.options.exactLoopbackHost && (request.headers.host !== `127.0.0.1:${request.socket.localPort}` ||
    request.headersDistinct.host?.length !== 1);
}

/** Gate admission before acquiring bytes or SDK state. O(1) plus a bounded body and tool work. */
async function handleRequest({ state, request, response }: {
  state: HttpServerState;
  request: IncomingMessage;
  response: ServerResponse;
}): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  if (hostRejected(state, request) || request.headers.origin !== undefined || !authorized({ request, token: state.token })) {
    response.writeHead(403, { Connection: 'close' }).end(); return;
  }
  if (request.url !== '/mcp') { response.writeHead(404).end(); return; }
  const allowed = state.options.sessionMode ? ['POST', 'GET', 'DELETE'] : ['POST'];
  if (!allowed.includes(request.method ?? '')) { response.writeHead(405, { Allow: allowed.join(', ') }).end(); return; }
  if (state.stopped || state.pending.size >= MAX_REQUESTS) { response.writeHead(503).end(); return; }
  await dispatchRequest({ state, request, response });
}

function connectSessionTransport(state: HttpServerState, sessionTransport: StreamableHTTPServerTransport): Promise<void> {
  return state.host.run({ transport: adaptSdkTransport({ transport: sessionTransport }) }).then(() => {
    const onmessage = sessionTransport.onmessage;
    sessionTransport.onmessage = (message, extra) => {
      onmessage?.(message, extra);
      // The SDK aborts the handler and suppresses its reply on cancellation. Use its
      // cancellable SSE response stream so the original POST can also finish draining.
      const cancellation = CancelledNotificationSchema.safeParse(message);
      if (cancellation.success && cancellation.data.params.requestId !== undefined) {
        sessionTransport.closeSSEStream(cancellation.data.params.requestId);
      }
    };
  });
}

type Dispatch = { state: HttpServerState; request: IncomingMessage; response: ServerResponse };

// A retained SDK session serves concurrent POSTs. A disconnect belongs only to that POST.
const callerSignal = new AsyncLocalStorage<AbortSignal>();

async function readDispatchBody({ request, response }: Omit<Dispatch, 'state'>): Promise<{ body: unknown } | undefined> {
  if (request.method !== 'POST') return { body: undefined };
  // Bound slow authenticated senders too. This timer never limits tool execution.
  const deadline = setTimeout(() => request.destroy(), 15_000);
  deadline.unref();
  try {
    const input = await readBody({ request });
    if (!('status' in input)) return input;
    response.writeHead(input.status, { Connection: 'close' }).end();
    return undefined;
  } finally { clearTimeout(deadline); }
}

/** The admitted SDK exchange owns failures after parsing, where the request ID is available. */
async function dispatchRequest(required: Dispatch): Promise<void> {
  const { state, response } = required;
  const input = await readDispatchBody(required);
  if (!input) return;
  try {
    const caller = new AbortController();
    response.once('close', () => { if (!response.writableFinished) caller.abort(); });
    if (response.destroyed) return;
    await callerSignal.run(caller.signal, () => dispatchSdkRequest({ ...required, body: input.body }));
  } catch (error) {
    const request = JSONRPCRequestSchema.safeParse(input.body);
    failDispatch({ options: state.options, response, error }, request.success ? { id: request.data.id } : {});
  }
}

async function dispatchSdkRequest({ state, request, response, body }: Dispatch & { body: unknown }): Promise<void> {
  const { sessionTransport } = state;
  if (sessionTransport) {
    state.sessionConnection ??= connectSessionTransport(state, sessionTransport);
    await state.sessionConnection;
    if (request.method === 'GET' && state.stopped) { response.writeHead(503).end(); return; }
    await sessionTransport.handleRequest(request, response, body);
    return;
  }
  // No sessionIdGenerator means stateless mode in the pinned SDK.
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  try {
    await state.host.run({ transport: adaptSdkTransport({ transport }) });
    await transport.handleRequest(request, response, body);
  } finally {
    // A secondary cleanup failure must not replace the request's original cause.
    try { await closeTransport({ transport, options: state.options }); } catch { /* closeTransport owns this incident. */ }
  }
}

function warnSafely({ options, message }: { options: McpHttpToolServerOptions; message: string }): void {
  const value = orFallbackSync({ work: () => options.warn?.(message), fallback: undefined, step: 'Warn about MCP HTTP listener' });
  observeTrackerReturn({ value });
}

function recordHttpIncident({ options, error, step }: { options: McpHttpToolServerOptions; error: unknown; step: string }): string {
  if (options.reporter) return recordFailureReference({ error, step, operation: 'mcp.http' }, { reporter: options.reporter });
  const id = mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') });
  // Legacy embeddings have only a text warning hook; send a fixed label and reference.
  const message = `${step} (error ${id})`;
  if (options.warn) warnSafely({ options, message });
  else orFallbackSync({ work: () => createConsoleLogger({ prefix: '[mcp]' }).warn({ message }), fallback: undefined, step });
  return id;
}

function failDispatch(
  { options, response, error }: { options: McpHttpToolServerOptions; response: ServerResponse; error: unknown },
  { id = null }: { id?: string | number | null } = {},
): void {
  const errorId = recordHttpIncident({ options, error, step: 'Dispatch MCP HTTP request' });
  if (response.destroyed) return;
  if (response.headersSent) { response.destroy(); return; }
  response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({
    jsonrpc: '2.0', id, error: {
      code: ErrorCode.InternalError, message: 'The tool server could not complete this request. Try again.', data: { errorId },
    },
  }));
}

async function closeTransport({ transport, options }: {
  transport: StreamableHTTPServerTransport | undefined; options: McpHttpToolServerOptions;
}): Promise<void> {
  try { await transport?.close(); }
  catch (error) {
    recordHttpIncident({ options, error, step: 'Close MCP HTTP transport' });
    throw error;
  }
}

/** Repair only the listener, retaining the exact URL/token and never replaying tool work. O(1). */
function repairListener({ state, server, port }: {
  state: HttpServerState;
  server: HttpServer;
  port: number;
}): void {
  if (state.stopped || server.listening || state.retry) return;
  warnSafely({ options: state.options, message: 'MCP HTTP listener unavailable; retrying automatically' });
  state.retry = setTimeout(() => {
    state.retry = undefined;
    if (!state.stopped && !server.listening) server.listen(port, '127.0.0.1');
  }, 1000);
  state.retry.unref();
}

async function closeListener(state: HttpServerState, server: HttpServer): Promise<void> {
  // End passive SSE first; otherwise server.close() would wait for the client forever.
  // Active POST streams retain accepted work until completion or client cancellation.
  state.sessionTransport?.closeStandaloneSSEStream();
  const listenerClosed = new Promise<void>((resolve, reject) => {
    server.close(error => error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve());
  });
  observed({ promise: listenerClosed });
  await Promise.allSettled(state.pending);
  if (state.sessionConnection) await afterSettled({ promise: state.sessionConnection });
  try { await closeTransport({ transport: state.sessionTransport, options: state.options }); }
  finally {
    server.closeIdleConnections();
    await listenerClosed;
  }
}

function createListener(state: HttpServerState): HttpServer {
  const { options, pending } = state;
  const server = (options.createHttpServer ?? createServer)((request, response) => {
    const work = handleRequest({ state, request, response }).catch((error: unknown) => {
      failDispatch({ options, response, error });
    });
    pending.add(work);
    // One settlement observer owns Set cleanup. The rejected branch cannot create a dangling chain.
    observed({ promise: work.then(() => { pending.delete(work); }, () => {
      pending.delete(work);
      response.destroy();
    }) });
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 15_000;
  server.maxConnections = MAX_REQUESTS;
  return server;
}

/** Bind a private loopback listener. Desktop requests use fresh stateless SDK transports;
 * run listeners opt into one retained SDK session and the same host-owned dispatch contract. Auth precedes body parsing; browsers are always refused.
 * @example const host = await startMcpHttpToolServer({ name, version, tools, resolveBaseUrl });
 * @throws Listen/configuration errors; the embedding owns degraded startup and retries.
 * @complexity O(body bytes + dispatched handler), with 16 requests and 1 MB per body maximum.
 */
export async function startMcpHttpToolServer(required: McpToolServerRequiredArgs, options: McpHttpToolServerOptions = {}): Promise<McpHttpToolServerHandle> {
  const send = options.fetchImpl ?? fetch;
  const fetchImpl: typeof fetch = (input, init) => {
    const caller = callerSignal.getStore();
    if (!caller) return send(input, init);
    const signal = init?.signal ? AbortSignal.any([caller, init.signal]) : caller;
    return send(input, { ...init, signal });
  };
  const reporter: NonNullable<McpToolServerOptions['reporter']> = options.reporter ?? {
    record: ({ error, step }) => ({ errorId: recordHttpIncident({ options, error, step }) }),
  };
  const state: HttpServerState = {
    host: createMcpToolServer(required, { ...options, fetchImpl, reporter }), token: randomBytes(32).toString('hex'), options, pending: new Set(),
    sessionTransport: options.sessionMode ? new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID }) : undefined,
    sessionConnection: undefined, closing: undefined, stopped: false, retry: undefined,
  };
  const server = createListener(state);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('MCP HTTP listener has no TCP address');
  const port = address.port;
  server.on('error', () => repairListener({ state, server, port }));
  server.on('close', () => repairListener({ state, server, port }));
  return {
    url: `http://127.0.0.1:${port}/mcp`, token: state.token,
    close(_required, _optional = {}) {
      state.stopped = true;
      clearTimeout(state.retry);
      state.closing ??= closeListener(state, server);
      return state.closing;
    },
  };
}

export interface McpHttpToolServerRuntime {
  /** Best-effort startup: absent until a listener binds; failures repair in the background. */
  capability(required: Record<string, never>, optional?: Record<string, never>): Promise<Pick<McpHttpToolServerHandle, 'url' | 'token'> | undefined>;
  /** Deliver a capability after binding, including initial recovery. Failed handoffs retry;
   * unsubscribe cancels pending deliveries. This must never be used to replay tool calls. */
  subscribe(required: { listener: (capability: Pick<McpHttpToolServerHandle, 'url' | 'token'>) => void | Promise<void> }, optional?: Record<string, never>): () => void;
  close(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
}

/** Own one shared HTTP listener independently of site/window lifecycles. No I/O until capability()
 * is called. Concurrent callers share a start; shutdown cancels retries and drains a pending bind.
 * @example const runtime = createMcpHttpToolServerRuntime({ name, version, tools, resolveBaseUrl });
 * @complexity O(1) state beyond the bounded HTTP listener and caller-supplied tool table.
 */
export function createMcpHttpToolServerRuntime(required: McpToolServerRequiredArgs,
  { start = startMcpHttpToolServer, ...options }: McpHttpToolServerOptions & { start?: typeof startMcpHttpToolServer } = {},
): McpHttpToolServerRuntime {
  const state: HttpRuntimeState = {
    required, options, start, host: undefined, starting: undefined, retry: undefined,
    stopped: false, closing: undefined, subscriptions: new Map(),
  };
  return {
    subscribe({ listener }, _optional = {}) { return subscribeHttpCapability(state, listener); },
    async capability(_required, _optional = {}) {
      const handle = await ensureListener(state);
      return handle ? { url: handle.url, token: handle.token } : undefined;
    },
    close(_required, _optional = {}) { return closeHttpRuntime(state); },
  };
}

interface HttpRuntimeState {
  required: McpToolServerRequiredArgs;
  options: McpHttpToolServerOptions;
  start: typeof startMcpHttpToolServer;
  host: McpHttpToolServerHandle | undefined;
  starting: Promise<McpHttpToolServerHandle | undefined> | undefined;
  retry: ReturnType<typeof setTimeout> | undefined;
  stopped: boolean;
  closing: Promise<void> | undefined;
  subscriptions: Map<(capability: Pick<McpHttpToolServerHandle, 'url' | 'token'>) => void, () => void>;
}

/** Single-flight bind; errors expose no capability or native error text. O(1) beyond bind. */
function ensureListener(state: HttpRuntimeState): Promise<McpHttpToolServerHandle | undefined> {
  const { start, required, options } = state;
  if (state.stopped) return Promise.resolve(undefined);
  if (state.host) return Promise.resolve(state.host);
  if (state.starting) return state.starting;
  state.starting = start(required, options).then(async handle => {
    if (state.stopped) { await handle.close({}); return undefined; }
    state.host = handle;
    for (const listener of state.subscriptions.keys()) listener({ url: handle.url, token: handle.token });
    return handle;
  }).catch(() => {
    if (!state.stopped) {
      warnSafely({ options: state.options, message: 'MCP HTTP listener unavailable; retrying automatically' });
      state.retry ??= setTimeout(() => { state.retry = undefined; void ensureListener(state); }, 1000);
      state.retry.unref();
    }
    return undefined;
  }).finally(() => { state.starting = undefined; });
  return state.starting;
}

function subscribeHttpCapability(state: HttpRuntimeState, listener: Parameters<McpHttpToolServerRuntime['subscribe']>[0]['listener']): () => void {
  if (state.stopped) return () => {};
  let cancelled = false;
  let deliveryRetry: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = () => {
    cancelled = true;
    clearTimeout(deliveryRetry);
    state.subscriptions.delete(deliver);
  };
  /** Retry only capability delivery. A subscriber's error never changes the bound host. O(1). */
  function deliver(capability: Pick<McpHttpToolServerHandle, 'url' | 'token'>): void {
    void Promise.resolve().then(() => { if (!cancelled) return listener(capability); }).catch(() => {
      if (cancelled) return;
      warnSafely({ options: state.options, message: 'MCP HTTP capability delivery unavailable; retrying automatically' });
      deliveryRetry = setTimeout(() => deliver(capability), 1000);
      deliveryRetry.unref();
    });
  }
  state.subscriptions.set(deliver, unsubscribe);
  if (state.host) deliver({ url: state.host.url, token: state.host.token });
  void ensureListener(state);
  return unsubscribe;
}

function closeHttpRuntime(state: HttpRuntimeState): Promise<void> {
  state.stopped = true;
  for (const unsubscribe of state.subscriptions.values()) unsubscribe();
  clearTimeout(state.retry);
  state.closing ??= (async () => { await state.starting; await state.host?.close({}); state.host = undefined; })();
  return state.closing;
}
