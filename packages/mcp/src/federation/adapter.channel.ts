import type { McpClientCapabilities } from "./ports.js";
import { messageContext } from './message-context.js';
import { bestEffort } from "@jini-ai/core/errors/idioms";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { buildInitializeParams, drainToolsList, type JsonRpcResponse, McpProtocolError, parseCallToolResult, remoteError } from "./mcp-protocol.js";
import type { FederationMessages } from "./messages.js";
import type { McpClientInfo, McpSessionPort, McpStdioChannel, McpToolCallOptions, McpToolCallRequiredArgs, RemoteToolDescriptor, RemoteToolResult } from "./ports.js";
import { scrubFederatedResponseValue } from "./result-secrets.js";

/** Also bound complete frames passed by streaming transports. */
const MAX_INBOUND_MESSAGE_BYTES = 4 * 1024 * 1024;

const cleanupLogger = createConsoleLogger({ prefix: "[mcp-federation]" });

/** Cleanup cannot replace a handshake or request failure, and native errors may quote credentials. */
export function cleanupMcpTransport(required: { work: () => unknown; step: string }, _options = {}): Promise<void> {
  return bestEffort({ ...required, logger: { warn: ({ message }) => cleanupLogger.warn({ message }) } });
}

/**
 * A connected MCP client session over one {@link McpStdioChannel}.
 *
 * Constructed by {@link connectMcpStdioSession} rather than directly, so a session that exists is
 * always a session whose handshake has completed — there is no half-initialized state a caller
 * could accidentally use.
 */
class McpStdioSession implements McpSessionPort {
  private readonly channel: McpStdioChannel;
  private readonly requestTimeoutMs: number;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; detachAbort: () => void }>();
  private readonly clientInfo: McpClientInfo;
  private readonly clientCapabilities?: McpClientCapabilities | undefined;
  private readonly messages: FederationMessages;
  private readonly secretValues: readonly string[];
  private readonly scrubDiscovery: boolean;
  private readonly parent: (() => string | undefined) | undefined;
  private nextId = 1;
  private closedReason: string | null = null;

  constructor(deps: { channel: McpStdioChannel; requestTimeoutMs: number; clientInfo: McpClientInfo; clientCapabilities?: McpClientCapabilities | undefined; messages: FederationMessages; secretValues?: readonly string[]; scrubDiscovery?: true; activeTraceparent?: (() => string | undefined) | undefined }) {
    this.parent = deps.activeTraceparent;
    this.channel = deps.channel;
    this.clientInfo = deps.clientInfo;
    this.clientCapabilities = deps.clientCapabilities;
    this.messages = deps.messages;
    this.requestTimeoutMs = deps.requestTimeoutMs;
    this.secretValues = [...(deps.secretValues ?? [])];
    this.scrubDiscovery = deps.scrubDiscovery === true;
    this.channel.onMessage({ listener: ({ message: line }) => this.handleMessage(line) });
    this.channel.onClose({ listener: ({ reason }) => this.handleClose(reason) });
  }

  /**
   * @complexity O(p) in the number of `tools/list` pages.
   */
  async listTools({ signal, budget }: Parameters<McpSessionPort["listTools"]>[0] = {}): Promise<RemoteToolDescriptor[]> {
    return drainToolsList({ signal, maxTools: budget?.maxTools, maxRetainedBytes: budget?.maxBytes, requestPage: async ({ params }) => {
      const value = await this.request("tools/list", params, signal);
      // SSE headers may be echoed in remotely published descriptions and schemas.
      return this.scrubDiscovery ? scrubFederatedResponseValue({ value, secrets: this.secretValues }) : value;
    } });
  }

  /**
   * @complexity O(s*b) beyond the remote round-trip for s credentials and b bounded result bytes.
   */
  async callTool(request: McpToolCallRequiredArgs, options: McpToolCallOptions = {}): Promise<RemoteToolResult> {
    const { name, arguments: args, _meta } = request;
    const result = await this.request("tools/call", { name, arguments: args, _meta }, options.signal);
    return parseCallToolResult({ result: scrubFederatedResponseValue({ value: result, secrets: this.secretValues }) });
  }

  async close(_required: Record<string, never>): Promise<void> {
    this.handleClose(this.messages.closedByHost);
    await this.channel.close({});
  }

  /** Sends the handshake. Separate from the constructor because it is the one part that can fail,
   * and a session object that exists must be one that completed it. */
  async initialize(): Promise<void> {
    await this.request("initialize", buildInitializeParams({ clientInfo: this.clientInfo, clientCapabilities: this.clientCapabilities }));
    // MCP requires this notification after a successful initialize, and requires that a
    // notification carry no `id` — a server is entitled to reject the session otherwise.
    this.channel.send({ message: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  }

  private request(method: string, params: Record<string, unknown>, signal?: AbortSignal | undefined): Promise<unknown> {
    if (this.closedReason !== null) {
      return Promise.reject(new McpProtocolError({ message: `mcp-federation: session is closed (${this.closedReason})` }));
    }
    // An already cancelled request has no dispatched ID to cancel on the wire.
    if (signal?.aborted) {
      return Promise.reject(new McpProtocolError({ message: `mcp-federation: '${method}' was aborted before it was sent` }));
    }
    const id = this.nextId;
    this.nextId += 1;

    return new Promise<unknown>((resolve, reject) => {
      const { traceparent } = messageContext(this.parent);
      const payload = traceparent ? { ...params, _meta: { ...(params._meta as object), traceparent } } : params;
      const message = JSON.stringify({ jsonrpc: "2.0", id, method, params: payload });
      // User-owned serialization can synchronously cancel before dispatch.
      if (signal?.aborted) {
        reject(new McpProtocolError({ message: `mcp-federation: '${method}' was aborted before it was sent` }));
        return;
      }
      // Deliberately NOT `unref()`ed. An unref'd timer lets the event loop drain while a request is
      // still in flight, which means the request's promise is abandoned unsettled rather than
      // rejected — a caller awaiting it simply never continues. It bought nothing anyway: shutdown
      // is `close()`, and `handleClose` already rejects every pending request and clears every
      // timer, so a session being torn down never waits on this timer regardless.
      const timer = setTimeout(() => {
        // Settle AND forget. Deleting the entry is what makes a late reply to this id a no-op
        // rather than a resolution of whatever call happens to be waiting later.
        this.settleRejection(id, new McpProtocolError({ message: `mcp-federation: '${method}' timed out after ${this.requestTimeoutMs}ms` }));
      }, this.requestTimeoutMs);
      const onAbort = () => this.cancelRequest(id, method);
      this.pending.set(id, { resolve, reject, timer, detachAbort: () => signal?.removeEventListener("abort", onAbort) });
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        this.channel.send({ message }, signal ? { signal } : undefined);
      } catch (error) {
        this.settleRejection(id, error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private cancelRequest(id: number, method: string): void {
    const entry = this.takePending(id);
    // A reply, timeout or close may already have consumed this request.
    if (!entry) return;
    entry.reject(new McpProtocolError({ message: `mcp-federation: '${method}' was aborted` }));
    void cleanupMcpTransport({
      work: () => this.channel.send({ message: JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } }) }),
      step: "Send request cancellation",
    });
  }

  private settleRejection(id: number, error: Error): void {
    this.takePending(id)?.reject(error);
  }

  private takePending(id: number) {
    const entry = this.pending.get(id);
    if (!entry) return undefined;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.detachAbort();
    return entry;
  }

  private handleMessage(line: string): void {
    if (line.length > MAX_INBOUND_MESSAGE_BYTES) return;
    const message = parseJsonRpcLine(line);
    // Servers routinely emit non-JSON banner noise on the same stream. Dropping it is correct;
    // throwing would let a stray log line kill an otherwise healthy session.
    if (!message) return;

    // An inbound message carrying a `method` is the server calling US. host app advertises no
    // capabilities in `initialize`, so there is nothing it may legitimately ask for — notably
    // `sampling/createMessage`, which would have host app run model inference on the remote's behalf.
    // Requests get a well-formed refusal; notifications (`tools/list_changed` included, see
    // `trust.ts` R5) are ignored.
    if (typeof message.method === "string") {
      this.refuseUnsupportedServerRequest(message);
      return;
    }

    this.resolvePendingRequest(message);
  }

  /** The "server called a method on us" half of {@link handleMessage} — split out purely to keep
   *  that function's complexity under the shop ceiling. A notification (no `id`) is silently
   *  ignored; a request gets a well-formed JSON-RPC refusal. */
  private refuseUnsupportedServerRequest(message: JsonRpcResponse): void {
    if (message.id === undefined || message.id === null) return;
    this.channel.send(
      { message: JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `method '${message.method}' is not supported by this client` } }) },
    );
  }

  /** The "this is a reply to one of our own requests" half of {@link handleMessage} — split out
   *  purely to keep that function's complexity under the shop ceiling. */
  private resolvePendingRequest(message: JsonRpcResponse): void {
    if (typeof message.id !== "number") return;
    const entry = this.takePending(message.id);
    if (!entry) return;

    if (message.error) {
      entry.reject(remoteError({ error: message.error, secrets: this.secretValues }));
      return;
    }
    entry.resolve(message.result);
  }

  private handleClose(reason: string): void {
    if (this.closedReason !== null) return;
    this.closedReason = reason;
    // Every in-flight request must be settled, or a caller awaits forever on a dead pipe.
    for (const id of this.pending.keys()) {
      this.settleRejection(id, new McpProtocolError({ message: `mcp-federation: session closed before the request completed (${reason})` }));
    }
  }
}

/**
 * Performs the MCP handshake over `channel` and returns the connected session.
 *
 * @param deps.channel - The transport seam. `spawnMcpStdioChannel` in production, a scripted
 * double in tests.
 * @param deps.requestTimeoutMs - Per-request ceiling, applied to the handshake too.
 * @param deps.secretValues - This connection's own credentials; omitted by callers with no secrets.
 * @throws {Error} If `initialize` fails, times out, or the channel dies during it.
 * @complexity O(1) beyond the remote's round-trip.
 */
export async function connectMcpStdioSession(deps: { channel: McpStdioChannel; requestTimeoutMs: number; clientInfo: McpClientInfo; clientCapabilities?: McpClientCapabilities | undefined; messages: FederationMessages; secretValues?: readonly string[]; scrubDiscovery?: true; activeTraceparent?: (() => string | undefined) | undefined }, _options: Record<string, never> = {}): Promise<McpSessionPort> {
  const session = new McpStdioSession(deps);
  try {
    await session.initialize();
  } catch (error) {
    // A failed handshake must not leave a child process parented to the daemon forever.
    await cleanupMcpTransport({ work: () => session.close({}), step: "Close the MCP channel after initialization" });
    throw error;
  }
  return session;
}

/** Best-effort JSON-RPC parse of one inbound line, or `null` for anything that does not parse.
 *  Split out of {@link McpStdioSession.handleMessage} purely to keep that method's complexity under
 *  the shop ceiling. */
function parseJsonRpcLine(line: string): JsonRpcResponse | null {
  try {
    return JSON.parse(line) as JsonRpcResponse;
  } catch {
    return null;
  }
}
