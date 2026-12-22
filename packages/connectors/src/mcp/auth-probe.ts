/**
 * @file Asks a remote MCP server how it signs people in, before anything is saved.
 *
 * A pasted address (or a registry entry that states nothing) cannot say whether it
 * needs sign-in. One `initialize` request and, where that is refused, the server's
 * OAuth protected-resource metadata answer it. Anything else is a typed error, so
 * an address that was never reached is never reported as connected.
 */

import type { OAuthHttpPorts } from '@jini-ai/core/contracts/oauth';
import { discoverProtectedResourceMetadata } from '@jini-ai/oauth';
import { ConnectorError } from '../core/errors.js';

const PROBE_TIMEOUT_MS = 10_000;
const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jini-connectors', version: '1' } },
});

export interface ProbeConnectorAuthInput {
  readonly url: string;
  readonly http: OAuthHttpPorts;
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
    const response = await http.fetchFn({ url }, {
      method: 'POST',
      // A redirect target has not passed the URL guard, so it is never followed.
      redirect: 'manual',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: INITIALIZE,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    // Only the status and headers matter, and an event stream may never end.
    void response.body?.cancel().catch(() => undefined);
    return response;
  } catch (error) {
    throw new ConnectorError({
      code: 'CONNECTOR_UNREACHABLE',
      message: `could not reach the server at ${addressOf(url)}: ${error instanceof Error ? error.message : String(error)}`,
      cause: error,
    });
  }
}

function isMcpAnswer(response: Response): boolean {
  const type = response.headers.get('content-type') ?? '';
  return response.ok && /application\/json|text\/event-stream/i.test(type);
}

function isRedirect(response: Response): boolean {
  return (response.status >= 300 && response.status < 400) || response.type === 'opaqueredirect';
}

async function publishesOAuthMetadata(input: ProbeConnectorAuthInput, wwwAuthenticate: string | null): Promise<boolean> {
  const metadata = await discoverProtectedResourceMetadata(
    { ...input.http, resourceUrl: input.url },
    wwwAuthenticate === null ? {} : { wwwAuthenticate },
  );
  return metadata !== null;
}

/**
 * @returns `oauth` when the server asks for sign-in, `none` when it answers without it.
 * @throws {ConnectorError} For an unreachable server or any other answer.
 * @throws {OAuthError} When the URL guard or metadata discovery refuses an address.
 */
export async function probeConnectorAuth(input: ProbeConnectorAuthInput): Promise<'oauth' | 'none'> {
  if (!input.approvedPlainHttp) input.http.guard.assertSafeUrl({ raw: input.url, label: 'connector URL' });
  const response = await initialize(input);
  if (isRedirect(response)) throw checkFailed(input.url, 'answered with a redirect; use the final address');
  if (isMcpAnswer(response)) return 'none';
  if (input.approvedPlainHttp) {
    throw checkFailed(input.url, `answered HTTP ${response.status}; over plain http only a server without sign-in can be added`);
  }
  const challenge = response.headers.get('www-authenticate');
  if (response.status === 401 && challenge !== null && /\bbearer\b/i.test(challenge)) return 'oauth';
  if (!response.ok && (await publishesOAuthMetadata(input, challenge))) return 'oauth';
  throw checkFailed(input.url, `answered HTTP ${response.status} and is not an MCP server this app can add`);
}
