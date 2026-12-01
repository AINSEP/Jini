import { isRecord } from './is-record.js';

/**
 * @module mcp-ui
 *
 * The MCP Apps (`mcp-ui`) envelope: JSON-RPC 2.0 over `postMessage` between a host and a
 * sandboxed iframe View.
 *
 * MCP Apps became the first official MCP extension (SEP-1865) on 2026-01-26. Jini borrows its
 * **envelope and lifecycle** rather than inventing a message format, because the hard parts are
 * already settled there: request/response correlation by `id`, and the ordering rule that a host
 * MUST NOT send any request or notification to a View before receiving `initialized` — which is
 * the fix for the "posted before the iframe was listening" race.
 *
 * Re-verified 2026-07-28 against the primary source (`github.com/modelcontextprotocol/ext-apps`,
 * both `specification/2026-01-26/apps.mdx` [Stable] and `specification/draft/apps.mdx`) after an
 * audit found the bucket below had the wrong direction for two lifecycle messages and mis-typed a
 * third as fire-and-forget when the spec defines it as a request needing a response:
 *
 * - `ui/notifications/initialized` and `ui/notifications/size-changed` are **View→Host** (the
 *   sequence diagram is unambiguous: `UI ->> H: ui/notifications/initialized`, and the "Host
 *   Behavior" prose for size reads "hosts MUST **listen for** ... notifications **from the
 *   View**"). They were previously bucketed as Host-to-View notifications, i.e. backwards —
 *   now under {@link MCP_UI_VIEW_NOTIFICATIONS}.
 * - `ui/resource-teardown` (Host→View) carries an `id` and has success/error response shapes in
 *   the spec's own wire examples, and the prose is explicit: "Host SHOULD wait for a response
 *   before tearing down the resource (to prevent data loss)." That is a request, not a
 *   notification — moved to {@link MCP_UI_HOST_REQUESTS}.
 *
 * The View-to-Host request-teardown notification is also represented below. SDK consumers
 * own the remaining method names; this module keeps the host demo's lifecycle constants.
 *
 * **Sandbox.** The spec mandates `sandbox="allow-scripts allow-same-origin"`, which is safe
 *    *there* because the View is served from a separate origin behind a sandbox proxy. A host
 *    serving preview content from its own origin must NOT copy that line: `allow-same-origin`
 *    would hand the embedded document access to the host's origin. The host must enforce this at its iframe boundary.
 *
 * No transport here — this package touches no browser globals. These are pure builders and
 * parsers; the binding that owns the iframe does the posting.
 */

/** The View-to-Host initialization request used by the host lifecycle. */
export const MCP_UI_VIEW_METHODS = {
  initialize: 'ui/initialize',
} as const;

/**
 * Notifications the View may send the Host — fire-and-forget, no response expected or allowed.
 * The spec's own "Notifications (Host → View)" heading in the 2026-01-26 text is misleading for
 * two of these (see the module doc's audit note); the draft spec corrects this by giving these
 * two, plus its own new addition, an explicit "Notifications (View → Host)" heading.
 */
export const MCP_UI_VIEW_NOTIFICATIONS = {
  /** The View→Host handshake completion notification. Host MUST NOT send anything to the View before this arrives. */
  initialized: 'ui/notifications/initialized',
  /** The View SHOULD send this "when rendered content body size changes." */
  sizeChanged: 'ui/notifications/size-changed',
  /** Draft addition. The View asking to be torn down (e.g. a "Done" button); the Host MAY defer or ignore it, but if it accepts, it still owes the View {@link MCP_UI_HOST_REQUESTS.teardown}. */
  requestTeardown: 'ui/notifications/request-teardown',
} as const;

/**
 * Requests the Host may send the View, needing a response. Each request must attach an `id`
 * and correlate the reply so the Host can wait for acknowledgement before removing the View.
 */
export const MCP_UI_HOST_REQUESTS = {
  /**
   * Host MUST send this before tearing down the UI resource, for any reason. Per spec: "Host
   * SHOULD wait for a response before tearing down the resource (to prevent data loss)." — this
   * is the message the bug report flagged: bucketing it as a fire-and-forget notification means a
   * Host never learns whether the View acknowledged before disappearing.
   */
  teardown: 'ui/resource-teardown',
} as const;

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id: number | string;
  readonly method: string;
  readonly params?: Record<string, unknown> | undefined;
}

interface JsonRpcNotification {
  readonly jsonrpc: '2.0';
  readonly method: string;
  readonly params?: Record<string, unknown> | undefined;
}

interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: number | string;
  readonly result?: unknown;
  readonly error?: JsonRpcError;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

/** JSON-RPC 2.0 reserved codes, used so a View's failures read the same as any other client's. */
export const JSON_RPC_ERROR_CODES = {
  invalidRequest: -32600,
  methodNotFound: -32601,
} as const;

/** `params`, per §4.2, is "Array or Object" — a primitive there is not an under-specified call, it is a malformed one. */
function hasValidParams(value: Record<string, unknown>): boolean {
  if (!('params' in value)) return true;
  const params = value['params'];
  return typeof params === 'object' && params !== null;
}

/** The §5.1 error object: a Number `code` and a String `message` (plus optional `data`). */
function isJsonRpcErrorObject(required: { value: unknown }, _optional: Record<string, never> = {}): boolean {
  return isRecord(required) && typeof required.value['code'] === 'number' && typeof required.value['message'] === 'string';
}

/**
 * Whether an arbitrary value is a JSON-RPC 2.0 message.
 *
 * Messages arriving over `postMessage` are attacker-influenced input — any page able to reach the
 * frame can post anything. Validate before dispatch; never trust the shape.
 *
 * Found by live adversarial testing against a real sandboxed iframe (2026-07-28), NOT by static
 * review: a request whose `method` is a valid string but whose `id` is present and malformed
 * (e.g. an object, `{ jsonrpc: '2.0', id: { nested: true }, method: 'tools/call' }`) used to pass
 * this check — the `typeof value['method'] === 'string'` branch returned `true` unconditionally,
 * without ever looking at `id`'s type. A Host trusting that then had to build a JSON-RPC response
 * carrying a non-spec `id` back at the View, which the View's own correlation map (keyed by
 * string ids) could never match — not a crash, but a real protocol violation this function exists
 * specifically to catch. Now: if `id` is present at all, its type is checked before anything else,
 * for every message shape (request, notification, or response) — a notification legitimately has
 * no `id`, but a message that HAS one must have a valid one.
 *
 * The 2026-07-29 audit found the rest of that check was still far too generous, in three ways, all
 * of them reachable from anything able to post at the frame:
 *
 * - **`params` went unread.** Any string `method` returned `true` immediately, so
 *   `{method: 'tools/call', params: 'nope'}` reached dispatch and a handler reading
 *   `params.capabilityId` got `undefined` rather than a refusal. §4.2 fixes the type: Array or
 *   Object.
 * - **The four shapes were not kept apart.** JSON-RPC 2.0 defines request, notification, success
 *   response and error response as distinct, mutually exclusive objects. A message carrying both
 *   `method` and `result` passed as a request; one carrying both `result` and `error` passed as a
 *   response, which §5 forbids in as many words ("Either the result member or error member MUST be
 *   included, but both members MUST NOT be included").
 * - **`error` was accepted as any value at all**, `error: "boom"` included, so a host formatting
 *   `error.message` back to a user read a property off a string.
 *
 * A message whose `method` is present but not a string is rejected outright rather than falling
 * through to the response branch — reinterpreting a malformed request as a response is how one
 * bad message becomes two wrong behaviors.
 *
 * @param value - The raw `event.data`.
 * @returns True when the value is a well-formed JSON-RPC message.
 */
export function isJsonRpcMessage(required: { value: unknown }, _optional: Record<string, never> = {}): required is { value: JsonRpcMessage } {
  const candidate = { value: required.value };
  if (!isRecord(candidate)) return false;
  const { value } = candidate;
  if (value['jsonrpc'] !== '2.0') return false;
  if (!hasValidJsonRpcId({ value })) return false;

  if ('method' in value) {
    return isJsonRpcCallShape({ value });
  }

  // Response: correlated by `id`, carrying exactly one of `result` / `error`.
  if (!('id' in value)) return false;
  const hasResult = 'result' in value;
  const hasError = 'error' in value;
  if (hasResult === hasError) return false;
  return hasResult || isJsonRpcErrorObject({ value: value['error'] });
}

function hasValidJsonRpcId(
  { value }: { value: Record<string, unknown> },
  _optional: Record<string, never> = {},
): boolean {
  return !('id' in value) || typeof value['id'] === 'number' || typeof value['id'] === 'string';
}

function isJsonRpcCallShape(
  { value }: { value: Record<string, unknown> },
  _optional: Record<string, never> = {},
): boolean {
  // Request or notification: `id` present or not, but never a response's members alongside.
  return typeof value['method'] === 'string'
    && hasValidParams(value)
    && !('result' in value)
    && !('error' in value);
}

/** Whether a validated message expects a response (as opposed to being a notification). */
export function isJsonRpcRequest(required: { message: JsonRpcMessage }, _optional: Record<string, never> = {}): required is { message: JsonRpcRequest } {
  const { message } = required;
  return 'id' in message && typeof (message as JsonRpcRequest).method === 'string';
}

/**
 * Builds a request.
 *
 * @param id - Correlation id, unique per in-flight request. Doubles as the idempotency key: a
 * transport that redelivers (an SSE reconnect, a repeated post) must not execute twice.
 * @param method - Method name.
 * @param params - Optional parameters.
 */
export function createJsonRpcRequest({ id, method }: { id: number | string; method: string }, { params }: { params?: Record<string, unknown> | undefined } = {}
): JsonRpcRequest {
  return { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };
}

/** Builds a success response for `id`. */
export function createJsonRpcResult({ id, result }: { id: number | string; result: unknown }, _optional: Record<string, never> = {}): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

/** Builds an error response for `id`. */
export function createJsonRpcError({ id, code, message }: { id: number | string; code: number; message: string }, _optional: Record<string, never> = {}
): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export * from './mcp-ui-resource.js';
