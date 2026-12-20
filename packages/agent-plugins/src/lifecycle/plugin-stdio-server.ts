import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

type Fields = Record<string, unknown>;
type RequestId = string | number;

export interface PluginStdioTool {
  readonly description: string;
  readonly inputSchema: Fields;
  readonly run: (args: Fields, signal: AbortSignal) => object | Promise<object>;
  /** Supply a text summary, or return null to send only structured content. */
  readonly renderText?: (result: object) => string | null;
}

export interface PluginStdioServerRequired {
  readonly tools: Readonly<Record<string, PluginStdioTool>>;
  readonly serverInfo: { readonly name: string; readonly version: string };
}

export interface PluginStdioServerOptions {
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  /** Match legacy tool execution and method lookup error frames. */
  readonly legacyErrors?: boolean;
  readonly onClose?: () => void | Promise<void>;
}

const rpcCodes = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  TOOL_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
} as const;
type RpcErrorCode = keyof typeof rpcCodes;
type ToolErrorCode = 'TOOL_EXECUTION_FAILED' | 'TOOL_RESULT_ENCODING_FAILED';

export class PluginStdioServerError extends Error {
  constructor(readonly code: 'STDIN_FAILED' | 'STDOUT_FAILED' | 'SHUTDOWN_FAILED', message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'PluginStdioServerError';
  }
}

type Reply = (id: RequestId | null, body: Fields) => void;
type ActiveCalls = Map<RequestId, AbortController>;

function fields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requestId(value: unknown): value is RequestId {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function rpcError(reply: Reply, id: RequestId | null, code: RpcErrorCode, message: string): void {
  reply(id, { error: { code: rpcCodes[code], message, data: { code } } });
}

function unknownRpc(reply: Reply, id: RequestId, { code, message, legacyErrors }: {
  code: 'METHOD_NOT_FOUND' | 'TOOL_NOT_FOUND'; message: string; legacyErrors: boolean;
}): void {
  // Older clients expect a single error shape for both lookup failures.
  if (legacyErrors) {
    reply(id, { error: { code: rpcCodes[code], message: 'Unknown method or tool.' } });
    return;
  }
  rpcError(reply, id, code, message);
}

function executionError(reply: Reply, id: RequestId, error: unknown, legacyErrors: boolean): void {
  // Legacy clients expect only text, including their original fallback for non-Error throws.
  if (legacyErrors) {
    const text = error instanceof Error ? error.message : 'The request failed.';
    reply(id, { result: { isError: true, content: [{ type: 'text', text }] } });
    return;
  }
  const detail = error instanceof Error ? error.message : 'The handler threw a non-Error value.';
  toolError(reply, id, 'TOOL_EXECUTION_FAILED', detail || 'The plugin tool handler failed.');
}

function toolError(reply: Reply, id: RequestId, code: ToolErrorCode, message: string): void {
  reply(id, { result: { isError: true, content: [{ type: 'text', text: message }], structuredContent: { code } } });
}

async function runTool(call: { id: RequestId; tool: PluginStdioTool; args: Fields; reply: Reply; active: ActiveCalls; legacyErrors: boolean }): Promise<void> {
  const { id, tool, args, reply, active } = call;
  const controller = new AbortController();
  active.set(id, controller);
  let result: object;
  try {
    result = await tool.run(args, controller.signal);
  } catch (error) {
    executionError(reply, id, error, call.legacyErrors);
    return;
  } finally {
    active.delete(id);
  }
  try {
    const text = tool.renderText ? tool.renderText(result) : JSON.stringify(result);
    reply(id, { result: { content: text === null ? [] : [{ type: 'text', text }], structuredContent: result } });
  } catch {
    // Serialization and custom rendering can fail even after the tool itself succeeded.
    toolError(reply, id, 'TOOL_RESULT_ENCODING_FAILED', 'The plugin tool result could not be encoded as JSON.');
  }
}

function parseRequest(line: string, reply: Reply): Fields | undefined {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch {
    // Framing isolates a malformed JSON value to this line.
    rpcError(reply, null, 'PARSE_ERROR', 'The plugin request line is not valid JSON.');
    return;
  }
  if (!fields(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    rpcError(reply, null, 'INVALID_REQUEST', 'Expected a JSON-RPC 2.0 request with a method string.');
    return;
  }
  return request;
}

function callTool(call: { id: RequestId; params: Fields; reply: Reply; active: ActiveCalls; tools: ReadonlyMap<string, PluginStdioTool>; legacyErrors: boolean }): void {
  const { id, params, reply, active, tools, legacyErrors } = call;
  const args = params.arguments ?? {};
  if (typeof params.name !== 'string' || !fields(args)) {
    rpcError(reply, id, 'INVALID_PARAMS', 'tools/call requires a tool name and an optional arguments object.');
    return;
  }
  const tool = tools.get(params.name);
  if (!tool) {
    unknownRpc(reply, id, { code: 'TOOL_NOT_FOUND', message: `Unknown plugin tool "${params.name}".`, legacyErrors });
    return;
  }
  // A repeated ID would replace the controller of the earlier in-flight call.
  if (active.has(id)) {
    rpcError(reply, id, 'INVALID_REQUEST', 'The request ID already has an active plugin tool call.');
    return;
  }
  void runTool({ id, tool, args, reply, active, legacyErrors });
}

function handleNotification(method: unknown, params: Fields, active: ActiveCalls): void {
  // A notification can interrupt an in-flight call without blocking the line reader.
  if (method === 'notifications/cancelled' && requestId(params.requestId)) active.get(params.requestId)?.abort();
}

function dispatchRequest(request: Fields, context: {
  reply: Reply; active: ActiveCalls; serverInfo: PluginStdioServerRequired['serverInfo']; tools: ReadonlyMap<string, PluginStdioTool>; legacyErrors: boolean;
}): void {
  const { id, method } = request;
  const { reply, active, serverInfo, tools, legacyErrors } = context;
  const params = fields(request.params) ? request.params : {};
  if (id === undefined) {
    handleNotification(method, params, active);
    return;
  }
  if (!requestId(id)) {
    rpcError(reply, null, 'INVALID_REQUEST', 'The request ID must be a string or a finite number.');
    return;
  }
  switch (method) {
    case 'initialize':
      if (typeof params.protocolVersion !== 'string') {
        rpcError(reply, id, 'INVALID_PARAMS', 'initialize requires a protocolVersion string.');
        return;
      }
      reply(id, { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo } });
      return;
    case 'ping':
      reply(id, { result: {} });
      return;
    case 'tools/list':
      reply(id, { result: { tools: Array.from(tools, ([name, { run, renderText, ...metadata }]) => ({ ...metadata, name })) } });
      return;
    case 'tools/call':
      callTool({ id, params, reply, active, tools, legacyErrors });
      return;
    default:
      unknownRpc(reply, id, { code: 'METHOD_NOT_FOUND', message: `Unknown plugin RPC method "${method}".`, legacyErrors });
  }
}

function createReplyWriter(stdout: Writable, onFailure: (cause: unknown) => void) {
  const pendingWrites = new Set<Promise<void>>();
  const send: Reply = (id, body) => {
    const frame = JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n';
    const pending = new Promise<void>(resolve => {
      stdout.write(frame, error => {
        if (error) {
          // Failed callbacks can precede the stream's error event. Drain through that event.
          onFailure(error);
          setImmediate(resolve);
        } else {
          resolve();
        }
      });
    }).catch(onFailure);
    pendingWrites.add(pending);
    void pending.then(() => pendingWrites.delete(pending));
  };
  return { send, drain: () => Promise.all(pendingWrites) };
}

/** Serve newline-delimited plugin MCP requests until stdin closes or the caller closes the server. */
export function servePluginStdio(required: PluginStdioServerRequired, options: PluginStdioServerOptions = {}) {
  const { stdin = process.stdin, stdout = process.stdout, legacyErrors = false, onClose } = options;
  const { serverInfo } = required;
  const tools = new Map(Object.entries(required.tools));
  const active: ActiveCalls = new Map();
  const input = createInterface({ input: stdin, crlfDelay: Infinity, terminal: false });
  let closed = false;
  let streamFailure: PluginStdioServerError | undefined;

  const inputFailed = (cause: unknown) => {
    streamFailure ??= new PluginStdioServerError('STDIN_FAILED', 'Reading plugin requests from stdin failed.', cause);
    input.close();
  };
  const outputFailed = (cause: unknown) => {
    streamFailure ??= new PluginStdioServerError('STDOUT_FAILED', 'Writing plugin responses to stdout failed.', cause);
    input.close();
  };
  const writer = createReplyWriter(stdout, outputFailed);
  const reply: Reply = (id, body) => {
    // A handler can settle after EOF even if it ignores cancellation.
    if (!closed) writer.send(id, body);
  };
  input.on('error', inputFailed);
  stdout.on('error', outputFailed);
  input.on('line', line => {
    // readline can emit more lines from the current chunk even after close().
    if (closed) return;
    const request = parseRequest(line, reply);
    if (request) dispatchRequest(request, { reply, active, serverInfo, tools, legacyErrors });
  });
  const done = new Promise<void>((resolve, reject) => {
    input.once('close', async () => {
      closed = true;
      for (const controller of active.values()) controller.abort();
      active.clear();
      let cleanupFailure: PluginStdioServerError | undefined;
      try {
        await onClose?.();
      } catch (cause) {
        cleanupFailure = new PluginStdioServerError('SHUTDOWN_FAILED', 'The plugin shutdown hook failed.', cause);
      }
      await writer.drain();
      input.off('error', inputFailed);
      stdout.off('error', outputFailed);
      const failure = streamFailure ?? cleanupFailure;
      if (failure) reject(failure);
      else resolve();
    });
  });
  return { close: () => input.close(), done };
}
