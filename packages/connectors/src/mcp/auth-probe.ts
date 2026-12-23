/**
 * @file Asks a remote MCP server how it signs people in, before anything is saved.
 *
 * A pasted address (or a registry entry that states nothing) cannot say whether it
 * needs sign-in. One `initialize` request and, where that is refused, the server's
 * OAuth protected-resource metadata answer it. Anything else is a typed error, so
 * an address that was never reached is never reported as connected.
 */

import { decodeSseFrames } from '@jini-ai/core/primitives';
import type { OAuthHttpPorts } from '@jini-ai/core/contracts/oauth';
import { ConnectorError } from '../core/errors.js';

const PROBE_TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 64 * 1024;
const MAX_ANSWER_EVENTS = 32;
const INITIALIZE_ID = 1;
const PROBE_VERSION = '2025-06-18';
const MCP_VERSIONS: ReadonlySet<string> = new Set(['2024-11-05', '2025-03-26', PROBE_VERSION, '2025-11-25']);
const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: INITIALIZE_ID,
  method: 'initialize',
  params: { protocolVersion: PROBE_VERSION, capabilities: {}, clientInfo: { name: 'jini-connectors', version: '1' } },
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

async function initialize({ url, http }: ProbeConnectorAuthInput, signal: AbortSignal): Promise<Response> {
  try {
    return await http.fetchFn({ url }, {
      method: 'POST',
      // A redirect target has not passed the URL guard, so it is never followed.
      redirect: 'manual',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: INITIALIZE,
      // Also bounds reading the answer's body.
      signal,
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

/** Read bounded bytes and release the body on early success, failure, or deadline. */
async function* answerChunks(response: Response, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    let size = 0;
    signal.throwIfAborted();
    for (;;) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) return;
      size += chunk.value.byteLength;
      if (size > MAX_ANSWER_BYTES) throw new RangeError('its answer is larger than 64 KB');
      yield chunk.value;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
  if (message['id'] !== INITIALIZE_ID) return 'its MCP reply did not match the initialize request';
  const { error, result } = message;
  if (isObject(error)) return `JSON-RPC error ${String(error['code'])}: ${String(error['message']).slice(0, 200)}`;
  const reply = !Object.hasOwn(message, 'error') && !Object.hasOwn(message, 'method');
  return reply && validInitialize(result) ? null : 'it sent JSON that is not an MCP initialize result';
}

function validInitialize(result: unknown): boolean {
  if (!isObject(result)) return false;
  const { protocolVersion, capabilities, serverInfo } = result;
  if (typeof protocolVersion !== 'string' || !MCP_VERSIONS.has(protocolVersion) || !isObject(capabilities)) return false;
  return isObject(serverInfo) && typeof serverInfo['name'] === 'string' && typeof serverInfo['version'] === 'string';
}

async function readJsonProblem(response: Response, signal: AbortSignal): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of answerChunks(response, signal)) chunks.push(chunk);
  return jsonProblem(Buffer.concat(chunks).toString('utf8'));
}

async function readStreamProblem(response: Response, signal: AbortSignal): Promise<string | null> {
  let events = 0;
  const source = answerChunks(response, signal);
  for await (const { data } of decodeSseFrames({ source }, { flushFinalFrame: false, maxBufferChars: MAX_ANSWER_BYTES })) {
    if (jsonProblem(data) === null) return null;
    events += 1;
    if (events >= MAX_ANSWER_EVENTS) break;
  }
  return 'its event stream did not send a matching MCP initialize result';
}

interface Answer {
  /** Null for an MCP answer; otherwise what to add to the error, possibly nothing. */
  readonly problem: string | null;
  /** A successful answer that is neither JSON nor a stream is a web page, not a protected server. */
  readonly checkMetadata: boolean;
}

async function readAnswer(response: Response, signal: AbortSignal): Promise<Answer> {
  const type = response.headers.get('content-type') ?? '';
  const json = response.ok && /application\/json/i.test(type);
  const stream = response.ok && /text\/event-stream/i.test(type);
  if (!json && !stream) {
    discard(response);
    return { problem: '', checkMetadata: !response.ok };
  }
  try {
    const problem = json ? await readJsonProblem(response, signal) : await readStreamProblem(response, signal);
    return { problem, checkMetadata: json };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { problem: `its answer could not be read: ${detail}`, checkMetadata: json };
  }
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
  // An approved plain-HTTP endpoint already passed the host's explicit LAN URL policy.
  if (!input.approvedPlainHttp) input.http.guard.assertSafeUrl({ raw: input.url, label: 'connector URL' });
  const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  const response = await initialize(input, signal);
  if (isRedirect(response)) {
    discard(response);
    throw checkFailed(input.url, 'answered with a redirect; use the final address');
  }
  const { problem, checkMetadata } = await readAnswer(response, signal);
  if (problem === null) return 'none';
  return signInFromRefusal(input, { response, checkMetadata, reason: problem === '' ? '' : ` (${problem})` });
}
