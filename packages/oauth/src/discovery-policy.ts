import type { OAuthDiscoveryPolicy, OAuthEmptyArgs, OAuthUrlGuard } from '@jini-ai/core/contracts/oauth';
export type { OAuthDiscoveryPolicy } from '@jini-ai/core/contracts/oauth';
import { OAuthError } from './errors.js';

type DiscoveryPolicyOptions = { readonly guard?: OAuthUrlGuard };

function rejectMetadata({ message }: { message: string }, options: { cause?: unknown } = {}): never {
  throw new OAuthError({
    code: 'OAUTH_UNSAFE_ENDPOINT', message,
    operatorAction: 'Check the authorization server issuer and discovery endpoints before connecting.',
  }, options);
}

function parseMetadataEndpoint({ endpoint, label }: {
  endpoint: unknown; label: string;
}, { guard }: DiscoveryPolicyOptions): URL {
  const invalid = `${label} is not an absolute ${guard ? 'URL' : 'HTTPS URL'}`;
  if (typeof endpoint !== 'string') rejectMetadata({ message: invalid });
  try {
    guard?.assertSafeUrl({ raw: endpoint, label });
  } catch (cause) {
    rejectMetadata({ message: `${label} was rejected by the URL guard` }, { cause });
  }
  // Discovery uses the advertised string, so a guard cannot substitute a safer URL.
  try {
    return new URL(endpoint);
  } catch {
    rejectMetadata({ message: invalid });
  }
}

function allowsMetadataScheme({ protocol, hostname }: {
  protocol: string; hostname: string;
}, { guard }: DiscoveryPolicyOptions): boolean {
  if (protocol === 'https:') return true;
  if (!guard || protocol !== 'http:') return false;
  // URL.hostname canonicalizes IPv4 and retains brackets around IPv6.
  return hostname === 'localhost' || hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname);
}

function assertMetadataEndpoint({ endpoint, key, origin }: {
  endpoint: unknown; key: string; origin: string;
}, options: DiscoveryPolicyOptions): void {
  if (endpoint === undefined || endpoint === null) return;
  const label = `OAuth metadata ${key}`;
  const url = parseMetadataEndpoint({ endpoint, label }, options);
  const httpsOriginError = `${label} does not share the issuer's HTTPS origin`;
  if (!allowsMetadataScheme(url, options)) {
    rejectMetadata({ message: options.guard ? `${label} must use HTTPS or loopback HTTP` : httpsOriginError });
  }
  if (url.origin !== origin || url.username || url.password) {
    rejectMetadata({ message: options.guard
      ? `${label} must share the issuer's origin and contain no userinfo`
      : httpsOriginError });
  }
}

/**
 * Require an exact issuer match and same-origin endpoints without userinfo.
 * Endpoints require HTTPS. Only an explicit guard can permit loopback HTTP.
 */
export function createIssuerBoundDiscoveryPolicy(
  _requiredArgs: OAuthEmptyArgs, options: DiscoveryPolicyOptions = {},
): OAuthDiscoveryPolicy {
  return {
    assertMetadata({ issuer, document }) {
      // Direct-document discovery skips issuer comparison. Compare the original strings
      // before URL canonicalization or fallback can hide a substitution (RFC 8414 §3.3).
      if (document.issuer !== undefined && document.issuer !== issuer)
        rejectMetadata({ message: 'OAuth metadata issuer does not equal the requested issuer' });
      const origin = new URL(issuer).origin;
      for (const key of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'device_authorization_endpoint']) {
        assertMetadataEndpoint({ endpoint: document[key], key, origin }, options);
      }
    },
  };
}
