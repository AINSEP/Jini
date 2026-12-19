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

function assertMetadataEndpoint({ endpoint, key, origin }: {
  endpoint: unknown; key: string; origin: string;
}, { guard }: DiscoveryPolicyOptions = {}): void {
  if (endpoint === undefined || endpoint === null) return;
  const label = `OAuth metadata ${key}`;
  if (typeof endpoint !== 'string')
    rejectMetadata({ message: `${label} is not an absolute ${guard ? 'URL' : 'HTTPS URL'}` });
  let url: URL;
  try {
    url = guard ? guard.assertSafeUrl({ raw: endpoint, label }) : new URL(endpoint);
  } catch (cause) {
    if (guard) rejectMetadata({ message: `${label} was rejected by the URL guard` }, { cause });
    rejectMetadata({ message: `${label} is not an absolute HTTPS URL` });
  }
  if ((!guard && url.protocol !== 'https:') || url.origin !== origin || url.username || url.password) {
    rejectMetadata({ message: guard
      ? `${label} must share the issuer's origin and contain no userinfo`
      : `${label} does not share the issuer's HTTPS origin` });
  }
}

/**
 * Require an exact issuer match and same-origin endpoints without userinfo.
 * Endpoints require HTTPS by default. An optional guard decides which schemes
 * to allow, including loopback HTTP when explicitly enabled for development.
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
