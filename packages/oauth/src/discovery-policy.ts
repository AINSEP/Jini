import { isIP } from 'node:net';
import { isDeployedApiHostname } from '@jini-ai/core/net';
import type { OAuthDiscoveryPolicy, OAuthEmptyArgs, OAuthUrlGuard } from '@jini-ai/core/contracts/oauth';
export type { OAuthDiscoveryPolicy } from '@jini-ai/core/contracts/oauth';
import { isLoopbackHost } from './endpoint-safety.js';
import { OAuthError } from './errors.js';

type DiscoveryPolicyOptions = {
  readonly guard?: OAuthUrlGuard;
  readonly endpointOrigin?: 'same-origin' | 'same-site' | 'any';
  /**
   * Extra endpoint origins the strict modes accept, keyed by the exact requested issuer. Each entry
   * is a full public https origin such as `https://registration.example.net`; there is no wildcard.
   * It relaxes only the origin comparison: the URL guard and the other endpoint checks still apply.
   */
  readonly trustedIssuerOrigins?: Readonly<Record<string, readonly string[]>>;
};

function rejectMetadata({ message }: { message: string }, options: { cause?: unknown } = {}): never {
  throw new OAuthError({
    code: 'OAUTH_UNSAFE_ENDPOINT', message,
    operatorAction: 'Check the authorization server issuer and discovery endpoints before connecting.',
  }, options);
}

function isListableOrigin({ entry }: { entry: string }): boolean {
  let url: URL;
  try { url = new URL(entry); } catch { return false; }
  // Equality with the parsed origin refuses paths, userinfo and alternate spellings.
  if (url.origin !== entry || url.protocol !== 'https:') return false;
  if (entry.includes('*') || url.hostname.endsWith('.')) return false;
  return isDeployedApiHostname({ hostname: url.hostname });
}

/** Copied at construction, so later mutation of the host's lists cannot widen the policy. */
function trustedOrigins({ lists }: { lists: Readonly<Record<string, readonly string[]>> }): ReadonlyMap<string, ReadonlySet<string>> {
  return new Map(Object.entries(lists).map(([issuer, entries]) => {
    const invalid = entries.findIndex(entry => !isListableOrigin({ entry }));
    if (invalid >= 0) {
      rejectMetadata({ message: `trustedIssuerOrigins[${JSON.stringify(issuer)}][${invalid}] is not an exact public https origin` });
    }
    return [issuer, new Set(entries)];
  }));
}

function parseAbsoluteUrl({ endpoint, invalid }: { endpoint: unknown; invalid: string }): { url: URL; raw: string } {
  if (typeof endpoint !== 'string') rejectMetadata({ message: invalid });
  // Discovery uses the advertised string, so a guard cannot substitute a safer URL.
  try {
    return { url: new URL(endpoint), raw: endpoint };
  } catch {
    rejectMetadata({ message: invalid });
  }
}

function assertGuardedUrl({ guard, raw, label }: { guard: OAuthUrlGuard; raw: string; label: string },
  metadata?: { key: string; origins: string },
): void {
  try {
    guard.assertSafeUrl({ raw, label });
  } catch (cause) {
    // Issuer diagnostics already identify the rejected input, so preserve the host's error.
    if (!metadata) {
      if (cause instanceof OAuthError) throw cause;
      rejectMetadata({ message: `${label} was rejected by the URL guard` }, { cause });
    }
    const { key, origins } = metadata;
    // Preserve the host’s typed diagnostic and operator action.
    if (cause instanceof OAuthError) {
      throw new OAuthError({
        code: 'OAUTH_UNSAFE_ENDPOINT',
        message: `OAuth metadata ${key} failed the URL guard: ${cause.message} ${origins}`,
        operatorAction: cause.operatorAction,
      }, { cause });
    }
    rejectMetadata({ message: `OAuth metadata ${key} was rejected by the URL guard ${origins}` }, { cause });
  }
}

function allowsMetadataScheme({ protocol, hostname }: {
  protocol: string; hostname: string;
}, { guard }: DiscoveryPolicyOptions): boolean {
  if (protocol === 'https:') return true;
  if (!guard || protocol !== 'http:') return false;
  return isLoopbackHost({ hostname });
}

function siteHostname(hostname: string): string {
  const host = hostname.replace(/\.$/, '');
  // IP literals have no registrable domain and must match as whole addresses.
  if (isIP(host.replace(/^\[|\]$/g, ''))) return host;
  // The repo has no public-suffix helper. Last-two-label matching cannot distinguish
  // registrants under multi-label public suffixes (for example, co.uk).
  return host.split('.').slice(-2).join('.');
}

function assertEndpointOrigin({ url, issuer, label, origins, trusted }: {
  url: URL; issuer: URL; label: string; origins: string; trusted: ReadonlySet<string> | undefined;
}, { endpointOrigin = 'any' }: DiscoveryPolicyOptions): void {
  if (trusted?.has(url.origin)) return;
  // The strict modes are opt-in because RFC 8414 allows endpoints on other origins.
  if (endpointOrigin === 'same-origin' && url.origin !== issuer.origin) {
    rejectMetadata({ message: `${label} failed endpointOrigin "same-origin" ${origins}` });
  }
  // Same-site permits different subdomains and ports within the same domain.
  if (endpointOrigin === 'same-site' && siteHostname(url.hostname) !== siteHostname(issuer.hostname)) {
    rejectMetadata({ message: `${label} failed endpointOrigin "same-site" ${origins}` });
  }
}

function assertMetadataEndpoint({ endpoint, key, issuer, trusted }: {
  endpoint: unknown; key: string; issuer: URL; trusted: ReadonlySet<string> | undefined;
}, options: DiscoveryPolicyOptions): void {
  if (endpoint === undefined || endpoint === null) return;
  const label = `OAuth metadata ${key}`;
  const { url, raw } = parseAbsoluteUrl({ endpoint, invalid:
    `${label} is not an absolute HTTPS URL (endpoint origin unavailable, issuer origin ${issuer.origin})` });
  const origins = `(endpoint origin ${url.origin}, issuer origin ${issuer.origin})`;
  // Check the advertised URL itself because discovery keeps its original spelling.
  if (!allowsMetadataScheme(url, options)) {
    rejectMetadata({ message: `${label} must use HTTPS${options.guard ? ' or loopback HTTP' : ''} ${origins}` });
  }
  // Report only origins so embedded credentials cannot appear in the diagnostic.
  if (url.username || url.password) {
    rejectMetadata({ message: `${label} must not contain URL userinfo ${origins}` });
  }
  if (options.guard) {
    assertGuardedUrl({ guard: options.guard, raw, label: `discovered ${key.replaceAll('_', ' ')}` }, { key, origins });
  }
  assertEndpointOrigin({ url, issuer, label, origins, trusted }, options);
}

/**
 * Require exact issuer equality and absolute HTTPS endpoints without userinfo. A supplied URL
 * guard validates destinations and can permit loopback HTTP. Endpoint origin restrictions are opt-in.
 */
// openid-client's direct-document discovery does not compare issuers. Keep that comparison here
// against the original document: URL canonicalization would weaken this policy's exact equality,
// and a compatibility fallback for an omitted issuer must never hide a supplied hostile value.
export function createIssuerBoundDiscoveryPolicy(
  _requiredArgs: OAuthEmptyArgs, options: DiscoveryPolicyOptions = {},
): OAuthDiscoveryPolicy {
  const trustedByIssuer = trustedOrigins({ lists: options.trustedIssuerOrigins ?? {} });
  return {
    assertMetadata({ issuer, document }) {
      // RFC 8414 section 3.3: a mismatched issuer was previously silently adopted. When this
      // policy runs (by default), reject the substitution instead of trusting a different server's metadata.
      if (document.issuer !== undefined && document.issuer !== issuer)
        rejectMetadata({ message: 'OAuth metadata issuer does not equal the requested issuer' });
      // Validate the requested issuer even when the metadata advertises no endpoints.
      const label = 'authorization server issuer';
      if (options.guard) assertGuardedUrl({ guard: options.guard, raw: issuer, label });
      const issuerUrl = options.guard
        ? parseAbsoluteUrl({ endpoint: issuer, invalid: `${label} is not an absolute URL` }).url
        : new URL(issuer);
      for (const key of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'device_authorization_endpoint']) {
        assertMetadataEndpoint({ endpoint: document[key], key, issuer: issuerUrl, trusted: trustedByIssuer.get(issuer) }, options);
      }
    },
  };
}
