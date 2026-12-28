import type { OAuthFetch } from '@jini-ai/core/contracts/oauth';
import { deriveCodeChallenge } from '../pkce.js';

const issuer = 'https://oauth.example.test';
const authorizationEndpoint = issuer + '/authorize';
const tokenEndpoint = issuer + '/token';

interface TestClient {
  readonly clientId: string;
  readonly redirectUri: string;
}
interface Grant {
  readonly challenge: string;
  readonly scope: string | null;
}

function invalidGrant(): Response {
  return Response.json({ error: 'invalid_grant' }, { status: 400 });
}

function matchesChallenge(verifier: string, challenge: string): boolean {
  try {
    return deriveCodeChallenge({ codeVerifier: verifier }) === challenge;
  } catch (error) {
    // Invalid verifier syntax is reported to the client as a failed grant.
    if (!(error instanceof Error)) throw error;
    return false;
  }
}

function matchesClient(params: URLSearchParams, client: TestClient): boolean {
  return params.get('client_id') === client.clientId && params.get('redirect_uri') === client.redirectUri;
}

function readGrant(query: URLSearchParams, client: TestClient): Grant {
  const challenge = query.get('code_challenge');
  // Require a registered public client and callback before issuing a fixture code.
  const requestsCode = query.get('response_type') === 'code' && query.get('code_challenge_method') === 'S256';
  if (!matchesClient(query, client) || !requestsCode || !challenge) {
    throw new Error('Invalid test authorization request');
  }
  return { challenge, scope: query.get('scope') };
}

function isBoundGrant(body: URLSearchParams, client: TestClient, grant: Grant): boolean {
  return matchesClient(body, client) && matchesChallenge(body.get('code_verifier') ?? '', grant.challenge);
}

/** In-memory public-client OAuth fixture. Each instance simulates one authorization server
 * with deterministic, single-use codes and no network listener. Follow authorize()'s callback
 * in the test and inject fetchFn into the client for discovery and token exchange.
 */
export function createTestAuthorizationServer(client: TestClient, _optional: Record<string, never> = {}) {
  const grants = new Map<string, Grant>();
  let sequence = 0;

  function authorize({ url }: { url: string | URL }): URL {
    const request = new URL(url);
    // A test should fail if the client navigates to the wrong endpoint.
    if (request.origin + request.pathname !== authorizationEndpoint) {
      throw new Error('Unexpected test authorization endpoint');
    }
    const grant = readGrant(request.searchParams, client);
    sequence += 1;
    const code = 'test-code-' + sequence;
    grants.set(code, grant);
    const callback = new URL(client.redirectUri);
    callback.searchParams.set('code', code);
    const state = request.searchParams.get('state');
    if (state !== null) callback.searchParams.set('state', state);
    return callback;
  }

  async function exchange(request: Request): Promise<Response> {
    const body = new URLSearchParams(await request.text());
    if (body.get('grant_type') !== 'authorization_code') {
      return Response.json({ error: 'unsupported_grant_type' }, { status: 400 });
    }
    const code = body.get('code') ?? '';
    const grant = grants.get(code);
    // The grant binds the client, callback and PKCE verifier before it can be redeemed.
    if (!grant || !isBoundGrant(body, client, grant)) return invalidGrant();
    grants.delete(code);
    return Response.json({
      access_token: 'test-token-' + code, token_type: 'Bearer', expires_in: 3600,
      ...(grant.scope === null ? {} : { scope: grant.scope }),
    });
  }

  const fetchFn: OAuthFetch = async ({ url }, init) => {
    const request = new Request(url, init);
    request.signal.throwIfAborted();
    if (request.method === 'POST' && request.url === tokenEndpoint) return exchange(request);
    if (request.method === 'GET' && request.url === issuer + '/.well-known/oauth-authorization-server') {
      return Response.json({
        issuer, authorization_endpoint: authorizationEndpoint, token_endpoint: tokenEndpoint,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      });
    }
    // Never reach the network for unexpected requests.
    return new Response(null, { status: 404 });
  };
  return { issuer, authorizationEndpoint, tokenEndpoint, authorize, fetchFn };
}
