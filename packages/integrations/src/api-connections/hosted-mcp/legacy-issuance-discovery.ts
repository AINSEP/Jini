import type { OAuthHttpPorts } from '@jini-ai/core/contracts/oauth';
import type { IssuanceV2, LegacyIssuance } from '../issuance.js';

function discoveryUnavailable(): Error {
  return Object.assign(new Error('Hosted OAuth grant metadata discovery is unavailable. Retry migration.'), {
    code: 'OAUTH_GRANT_DISCOVERY_UNAVAILABLE',
  });
}

function permanentFetchFailure(error: unknown): boolean {
  // The injected transport signals policy refusal by name and OAuth protocol failures by code.
  const failure = error as { name?: unknown; code?: unknown } | null;
  return failure?.name === 'EgressRefusedError'
    || failure?.code === 'OAUTH_UNSAFE_ENDPOINT' || failure?.code === 'OAUTH_MALFORMED_RESPONSE';
}

function metadataUrl(raw: string, name: string, { guard }: OAuthHttpPorts): URL | null {
  try {
    const url = guard.assertSafeUrl({ raw, label: 'OAuth metadata identifier' });
    // RFC 8414 removes a terminating slash. RFC 9728 preserves a non-root resource path.
    const suffix = name === 'oauth-authorization-server' ? url.pathname.replace(/\/$/u, '') : url.pathname;
    url.pathname = `/.well-known/${name}${suffix === '/' ? '' : suffix}`;
    return url;
  } catch {
    // A refused or invalid identifier supplies no evidence and must not be fetched.
    return null;
  }
}

async function requestMetadata(url: URL, { guard, fetchFn }: OAuthHttpPorts): Promise<string | null> {
  let endpoint: URL;
  try {
    endpoint = guard.assertSafeUrl({ raw: url.href, label: 'OAuth metadata endpoint' });
  } catch {
    // The host checks the actual metadata target as well as the advertised identifier.
    return null;
  }
  try {
    const response = await fetchFn({ url: endpoint.href }, {
      method: 'GET', headers: { Accept: 'application/json' }, redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    // Inspect status without reading the body so an error page cannot affect classification.
    if (response.redirected || response.status !== 200) {
      void response.body?.cancel().catch(() => undefined);
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        throw discoveryUnavailable();
      }
      return null;
    }
    return await response.text();
  } catch (error) {
    // Only a transient failure leaves the sealed grant eligible for a later attempt.
    if (permanentFetchFailure(error)) return null;
    throw discoveryUnavailable();
  }
}

async function readMetadata(url: URL | null, ports: OAuthHttpPorts): Promise<Record<string, unknown> | null> {
  // An unusable metadata URL cannot prove anything about the legacy grant.
  if (url === null) return null;
  const text = await requestMetadata(url, ports);
  if (text === null) return null;
  try {
    const document: unknown = JSON.parse(text);
    return typeof document === 'object' && document !== null && !Array.isArray(document)
      ? document as Record<string, unknown> : null;
  } catch {
    // A malformed document is permanent evidence failure, even if HTTP succeeded.
    return null;
  }
}

function advertisedIssuer(document: Record<string, unknown> | null, identifier: string): string | null {
  // RFC 9728 requires the resource identifier to match; multiple issuers leave provenance ambiguous.
  if (document?.resource !== identifier) return null;
  const issuers = document.authorization_servers;
  if (!Array.isArray(issuers) || issuers.length !== 1) return null;
  const [issuer] = issuers;
  // RFC 8414 issuer identifiers have no query or fragment. Keep the exact wire spelling.
  return typeof issuer === 'string' && !/[?#]/u.test(issuer) ? issuer : null;
}

export async function verifyLegacyIssuance(
  evidence: LegacyIssuance, ports: OAuthHttpPorts, discoveryUrl?: string,
): Promise<IssuanceV2 | null> {
  const { key, client, tokenEndpoint, resource = null, scopes } = evidence;
  // A host URL locates metadata but cannot establish a resource parameter for refresh.
  const identifier = resource ?? discoveryUrl;
  // With no identifier, metadata cannot establish the grant's issuer.
  if (identifier === undefined) return null;
  const protectedResource = await readMetadata(metadataUrl(identifier, 'oauth-protected-resource', ports), ports);
  const issuer = advertisedIssuer(protectedResource, identifier);
  // Neither the resource origin nor the stored token endpoint establishes an issuer on its own.
  if (issuer === null) return null;
  const server = await readMetadata(metadataUrl(issuer, 'oauth-authorization-server', ports), ports);
  // Check both raw values before normalizing URLs or resealing the old client.
  if (server?.issuer !== issuer || server.token_endpoint !== tokenEndpoint) return null;
  // Mark pre-registered clients explicitly while preserving the existing dynamic marker.
  const registration: IssuanceV2['registration'] = evidence.kind === 'legacy-static'
    ? { kind: 'legacy-verified', clientKind: 'static' }
    : { kind: 'legacy-verified' };
  return { schema: 2, key, client, tokenEndpoint, resource, scopes, issuer, registration };
}
