import type { McpClientCapabilities } from "./ports.js";
import { messageHeaders } from './message-context.js';
import { decodeSseFrames } from "@jini-ai/core/primitives";
import type { McpBearerTokenSupplier } from "./adapter.http.js";
import type { FederationMessages } from "./messages.js";
import type { McpClientInfo, McpHttpLaunchSpec, McpSessionPort, McpStdioChannel } from "./ports.js";
import { cleanupMcpTransport, connectMcpStdioSession } from "./adapter.channel.js";

const MAX_FRAME_CHARS = 4 * 1024 * 1024;
const MAX_PENDING_POSTS = 64;

interface SseConnection {
  readonly activeTraceparent?: (() => string | undefined) | undefined;
  readonly spec: McpHttpLaunchSpec;
  readonly fetch: typeof fetch;
  readonly clientInfo: McpClientInfo;
  readonly clientCapabilities?: McpClientCapabilities | undefined;
  readonly messages: FederationMessages;
  readonly requestTimeoutMs: number;
  readonly bearerToken?: McpBearerTokenSupplier;
}

/** Legacy SSE advertises the POST address in the stream. Credentials stay on the approved origin. */
function resolvePostEndpoint(value: string, base: string): string {
  const approved = new URL(base);
  const url = URL.parse(value, approved);
  // URL credentials and fragments are never needed by the MCP POST exchange.
  if (!url || url.origin !== approved.origin || url.protocol !== approved.protocol || hasEmbeddedValues(url)) {
    throw new SseStreamError("the MCP SSE server advertised an invalid message endpoint");
  }
  return url.href;
}

function hasEmbeddedValues({ username, password, hash }: URL): boolean {
  return Boolean(username || password || hash);
}

class SseStreamError extends Error {}

/** Keep reads and credential suppliers bounded even if a host port ignores cancellation. */
async function abortable<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([stopped, work()]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function* streamChunks(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    while (true) {
      const chunk = await abortable(signal, () => reader.read());
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    void cleanupMcpTransport({ work: () => reader.cancel(), step: "Cancel the MCP SSE reader" });
    reader.releaseLock();
  }
}

async function openReceiveStream(
  { deps, headers, signal }: { deps: SseConnection; headers: Headers; signal: AbortSignal },
  _options = {},
): Promise<ReadableStream<Uint8Array>> {
  const response = await deps.fetch(deps.spec.url, { headers: { ...messageHeaders(Object.fromEntries(headers), deps.activeTraceparent), accept: "text/event-stream" }, signal, redirect: "error" });
  // The method and content type are part of the transport contract; never read an arbitrary error body.
  if (!response.ok) {
    void cleanupMcpTransport({ work: () => response.body?.cancel(), step: "Cancel the refused MCP SSE response" });
    throw new SseStreamError(`the MCP SSE stream returned HTTP ${response.status}`);
  }
  const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (!response.body || mediaType !== "text/event-stream") {
    void cleanupMcpTransport({ work: () => response.body?.cancel(), step: "Cancel the refused MCP SSE response" });
    throw new SseStreamError("the MCP SSE server did not return an event stream");
  }
  return response.body;
}

async function readStream(
  { deps, headers, signal, endpoint, onMessage }: { deps: SseConnection; headers: Headers; signal: AbortSignal; endpoint(url: string): void; onMessage(message: string): void },
  _options = {},
): Promise<void> {
  const body = await openReceiveStream({ deps, headers, signal });
  let announced = false;
  for await (const frame of decodeSseFrames({ source: streamChunks(body, signal) }, { maxBufferChars: MAX_FRAME_CHARS, flushFinalFrame: false })) {
    // Only the first endpoint establishes the session. A later event cannot reroute active calls.
    if (frame.event === "endpoint" && !announced) {
      endpoint(resolvePostEndpoint(frame.data, deps.spec.url));
      announced = true;
      continue;
    }
    if ((frame.event === "message" || frame.event === null) && announced) onMessage(frame.data);
  }
}

function createSseChannel(
  { deps, headers, bearer }: { deps: SseConnection; headers: Headers; bearer: string | undefined },
  _options = {},
) {
  const controller = new AbortController();
  let resolveEndpoint!: (url: string) => void;
  let rejectEndpoint!: (error: Error) => void;
  const endpoint = new Promise<string>((resolve, reject) => {
    resolveEndpoint = resolve;
    rejectEndpoint = reject;
  });
  let onMessage: Parameters<McpStdioChannel["onMessage"]>[0]["listener"] = () => {};
  let onClose: Parameters<McpStdioChannel["onClose"]>[0]["listener"] = () => {};
  let writes = Promise.resolve();
  let pendingPosts = 0;
  let closedReason: string | undefined;
  const close = (reason: string) => {
    if (closedReason !== undefined) return;
    closedReason = reason;
    controller.abort();
    rejectEndpoint(new Error(reason));
    onClose({ reason });
  };

  const channel: McpStdioChannel = {
    send({ message }, { signal } = {}) {
      if (controller.signal.aborted) return;
      // Remote requests can elicit a refusal. Bound the queue even if this server floods those requests.
      if (pendingPosts >= MAX_PENDING_POSTS) {
        close("the MCP SSE server exceeded the pending message limit");
        return;
      }
      pendingPosts += 1;
      // Launch the initialized notification before the first tools/list request.
      const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(deps.requestTimeoutMs), ...(signal ? [signal] : [])]);
      const outgoing = messageHeaders(Object.fromEntries(headers), deps.activeTraceparent);
      writes = writes.then(() => postMessage({ deps, headers: outgoing, bearer, endpoint, message, signal: deadline }))
        .catch(error => {
          // A cancelled call need not close the receive stream for other calls.
          if (!signal?.aborted) close(sseFailureReason(error, "could not send a message to the saved MCP SSE endpoint"));
        })
        .finally(() => { pendingPosts -= 1; });
    },
    onMessage({ listener }) { onMessage = listener; },
    onClose({ listener }) {
      onClose = listener;
      // The stream can end immediately after the endpoint event, before the session subscribes.
      if (closedReason !== undefined) listener({ reason: closedReason });
    },
    close() { close("the MCP SSE session was closed"); },
  };
  const timeout = setTimeout(() => close("the MCP SSE message endpoint was not announced before the connection timed out"), deps.requestTimeoutMs);
  void readStream({ deps, headers, signal: controller.signal, endpoint: resolveEndpoint, onMessage: message => onMessage({ message }) }).then(
    () => close("the MCP SSE stream ended"),
    error => close(sseFailureReason(error, "the MCP SSE stream could not be established or was interrupted")),
  );
  return { channel, ready: endpoint.finally(() => clearTimeout(timeout)) };
}

async function postMessage(
  { deps, headers, bearer, endpoint, message, signal }: { deps: SseConnection; headers: Readonly<Record<string, string>>; bearer: string | undefined; endpoint: Promise<string>; message: string; signal: AbortSignal },
  _options = {},
): Promise<void> {
  // A call cancelled while queued must never send its payload.
  if (signal.aborted) return;
  const url = await endpoint;
  const current = await abortable(signal, async () => deps.bearerToken?.({ url: deps.spec.url }, { signal }));
  // A shared credential may have been changed or revoked while the receive stream was open.
  if (current !== bearer) throw new Error("the MCP SSE session credential changed");
  if (signal.aborted) return;
  const response = await deps.fetch(url, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: message, signal, redirect: "error" });
  // Replies arrive on the receive stream. The POST response body is never needed.
  await response.body?.cancel();
  if (!response.ok) throw new SseStreamError(`the MCP SSE message endpoint returned HTTP ${response.status}`);
}

/** Only this adapter's own errors carry messages that are safe to report. */
function sseFailureReason(error: unknown, fallback: string): string {
  return error instanceof SseStreamError ? error.message : fallback;
}

/** Reuse the bidirectional session's handshake, request matching, and bounded tool discovery. */
export async function connectMcpSseSession(deps: SseConnection, _options = {}): Promise<McpSessionPort> {
  const signal = AbortSignal.timeout(deps.requestTimeoutMs);
  const headers = new Headers(Object.entries(deps.spec.headers));
  const bearer = await abortable(signal, async () => deps.bearerToken?.({ url: deps.spec.url }, { signal }));
  signal.throwIfAborted();
  if (bearer !== undefined) headers.set("authorization", `Bearer ${bearer}`);
  const { channel, ready } = createSseChannel({ deps, headers, bearer });
  await ready;
  const authorization = headers.get("authorization");
  const secretValues = [...Object.values(deps.spec.headers), ...headers.values()];
  if (authorization) secretValues.push(authorization.replace(/^\S+\s+/, ""));
  return connectMcpStdioSession({ channel, requestTimeoutMs: deps.requestTimeoutMs, clientInfo: deps.clientInfo, clientCapabilities: deps.clientCapabilities, messages: deps.messages, secretValues, scrubDiscovery: true });
}
