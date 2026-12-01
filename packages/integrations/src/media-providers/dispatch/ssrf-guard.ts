/** Asset URLs come from untrusted vendor responses. The injected client vets and pins
 * DNS answers; fetchMediaOutbound refuses redirects and bounds the entire download.
 */
import { isLoopbackApiHost, isBlockedExternalApiHostname, FETCH_TIMEOUT_MS } from '@jini-ai/core/net';
import { trimCharsEnd } from '@jini-ai/core/primitives';
import { defaultMediaOutboundMessages, fetchMediaOutbound, requireMediaGuardedFetch, requireMediaHttpClient } from './outbound.js';
import type { MediaOutboundOptions, MediaWireRequestInit } from './outbound.js';

type BaseUrlValidationResult = { readonly ok: true; readonly parsed: URL } | { readonly ok: false; readonly error: string; readonly forbidden: boolean };

function validateBaseUrlSync(baseUrl: string): BaseUrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(trimCharsEnd({ text: String(baseUrl), chars: '/' }));
  } catch {
    return { ok: false, error: 'Invalid baseUrl', forbidden: false };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: defaultMediaOutboundMessages.urlCredentialsBlocked, forbidden: true };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http/https allowed', forbidden: false };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (isLoopbackApiHost({ hostname }) || isBlockedExternalApiHostname({ hostname })) {
    return { ok: false, error: 'Internal IPs blocked', forbidden: true };
  }
  return { ok: true, parsed };
}

/** Fetch an asset through the host's guarded client; preserve early URL errors when no client exists. */
export async function assertAndFetchExternalAsset({ url }: { url: string }, { init = {}, ...outbound }: MediaOutboundOptions & { init?: MediaWireRequestInit | undefined } = {}): Promise<Response> {
  // Preserve the early URL diagnostic. DNS vetting belongs to the client that pins the socket,
  // not an independent lookup followed by a fetch that resolves the hostname a second time.
  if (outbound.httpClient === undefined) {
    const check = validateBaseUrlSync(url);
    if (!check.ok) throw new Error(`blocked download url (${check.error})`);
  }
  // Downloading an already-generated asset, not waiting on generation — UPLOAD-class (2min).
  return fetchMediaOutbound({ url, timeoutMs: FETCH_TIMEOUT_MS.UPLOAD, httpClient: requireMediaHttpClient(outbound), guardedFetch: requireMediaGuardedFetch(outbound) }, {
    ...outbound,
    init,
  });
}
