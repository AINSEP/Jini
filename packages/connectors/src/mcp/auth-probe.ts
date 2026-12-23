/**
 * @file Asks a remote MCP server how it signs people in, before anything is saved.
 *
 * A pasted address (or a registry entry that states nothing) cannot say whether it
 * needs sign-in. One `initialize` request and, where that is refused, the server's
 * OAuth protected-resource metadata answer it. Anything else is a typed error, so
 * an address that was never reached is never reported as connected.
 */

import type { OAuthHttpPorts } from '@jini-ai/core/contracts/oauth';
import { ConnectorError } from '../core/errors.js';

const PROBE_TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 64 * 1024;
const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jini-connectors', version: '1' } },
});

/**
 * Reads a server's OAuth protected-resource metadata, or `null` where it publishes none. Bind
 * `discoverProtectedResourceMetadata` from `@jini-ai/oauth`. Its errors carry an `OAUTH_*` `code`.
 */
export type DiscoverResourceMetadata = (
  required: OAuthHttpPorts & { readonly resourceUrl: string },
  optional?: { readonly wwwAuthenticate?: string },
) => Promise<object | null>;

export interface ProbeConnectorAuthInput {
  readonly url: string;
  readonly http: OAuthHttpPorts;
  readonly discoverResourceMetadata: DiscoverResourceMetadata;
  /** True only for a plain-http address the host's LAN policy has already approved. */
  readonly approvedPlainHttp: boolean;
}

// The path identifies the server; a query string may carry a token and is left out of messages.
function addressOf(url: string): string {
  const parsed = new URL(url);
  return parsed.origin + parsed.pathname;
}

function checkFailed(url: string, reason: string, cause?: unknown): ConnectorError {
  return new ConnectorError({
    code: 'CONNECTOR_CHECK_FAILED',
    message: `the server at ${addressOf(url)} ${reason}`,
    ...(cause === undefined ? {} : { cause }),
  });
}

async function initialize({ url, http }: ProbeConnectorAuthInput): Promise<Response> {
  try {
    return await http.fetchFn({ url }, {
      method: 'POST',
      // A redirect target has not passed the URL guard, so it is never followed.
      redirect: 'manual',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: INITIALIZE,
      // Also bounds reading the answer's body.
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ConnectorError({
      code: 'CONNECTOR_UNREACHABLE',
      message: `could not reach the server at ${addressOf(url)}: ${error instanceof Error ? error.message : String(error)}`,
      cause: error,
    });
  }
}

function discard(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}

/** @returns The body as text, or null when it exceeds the size cap. */
async function readCapped(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (reader === undefined) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** @returns Why a JSON body is not an MCP `initialize` result, or null when it is one. */
function jsonProblem(text: string): string | null {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return 'it sent invalid JSON';
  }
  if (!isObject(message) || message['jsonrpc'] !== '2.0') return 'it sent JSON that is not an MCP message';
  const { error, result } = message;
  if (isObject(error)) return `JSON-RPC error ${String(error['code'])}: ${String(error['message']).slice(0, 200)}`;
  if (isObject(result) && typeof result['protocolVersion'] === 'string') return null;
  return 'it sent JSON that is not an MCP initialize result';
}

async function readJsonProblem(response: Response): Promise<string | null> {
  try {
    const text = await readCapped(response);
    return text === null ? 'its answer is larger than 64 KB' : jsonProblem(text);
  } catch (error) {
    return `its answer could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}

interface Answer {
  /** Null for an MCP answer; otherwise what to add to the error, possibly nothing. */
  readonly problem: string | null;
  /** A successful answer that is neither JSON nor a stream is a web page, not a protected server. */
  readonly checkMetadata: boolean;
}

async function readAnswer(response: Response): Promise<Answer> {
  const type = response.headers.get('content-type') ?? '';
  if (response.ok && /application\/json/i.test(type)) {
    return { problem: await readJsonProblem(response), checkMetadata: true };
  }
  // A stream may never end, so its header is enough.
  discard(response);
  if (response.ok && /text\/event-stream/i.test(type)) return { problem: null, checkMetadata: false };
  return { problem: '', checkMetadata: !response.ok };
}

function isRedirect(response: Response): boolean {
  return (response.status >= 300 && response.status < 400) || response.type === 'opaqueredirect';
}

async function publishesOAuthMetadata(input: ProbeConnectorAuthInput, wwwAuthenticate: string | null): Promise<boolean> {
  try {
    const metadata = await input.discoverResourceMetadata(
      { ...input.http, resourceUrl: input.url },
      wwwAuthenticate === null ? {} : { wwwAuthenticate },
    );
    return metadata !== null;
  } catch (error) {
    // An ordinary API can answer every path with its own JSON. Unless the server advertised its
    // metadata, a malformed document only means that there is none.
    const advertised = /\bresource_metadata\s*=/i.test(wwwAuthenticate ?? '');
    if (!advertised && (error as { code?: unknown } | null)?.code === 'OAUTH_MALFORMED_RESPONSE') return false;
    throw error;
  }
}

function hasBearerChallenge(response: Response): boolean {
  return response.status === 401 && /\bbearer\b/i.test(response.headers.get('www-authenticate') ?? '');
}

/** Reads sign-in from an answer that is not an MCP one; `reason` explains it in a refusal. */
async function signInFromRefusal(
  input: ProbeConnectorAuthInput,
  { response, checkMetadata, reason }: { response: Response; checkMetadata: boolean; reason: string },
): Promise<'oauth'> {
  if (input.approvedPlainHttp) {
    throw checkFailed(input.url, `answered HTTP ${response.status}; over plain http only a server without sign-in can be added${reason}`);
  }
  if (hasBearerChallenge(response)) return 'oauth';
  if (checkMetadata && (await publishesOAuthMetadata(input, response.headers.get('www-authenticate')))) return 'oauth';
  throw checkFailed(input.url, `answered HTTP ${response.status} and is not an MCP server this app can add${reason}`);
}

/**
 * @returns `oauth` when the server asks for sign-in, `none` when it answers without it.
 * @throws {ConnectorError} For an unreachable server or any other answer.
 * @throws An error with an `OAUTH_*` code when the URL guard or metadata discovery refuses an address.
 */
export async function probeConnectorAuth(input: ProbeConnectorAuthInput): Promise<'oauth' | 'none'> {
  if (!input.approvedPlainHttp) input.http.guard.assertSafeUrl({ raw: input.url, label: 'connector URL' });
  const response = await initialize(input);
  if (isRedirect(response)) {
    discard(response);
    throw checkFailed(input.url, 'answered with a redirect; use the final address');
  }
  const { problem, checkMetadata } = await readAnswer(response);
  if (problem === null) return 'none';
  return signInFromRefusal(input, { response, checkMetadata, reason: problem === '' ? '' : ` (${problem})` });
}
