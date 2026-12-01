/** Asset URLs come from untrusted vendor responses. The injected client vets and pins
 * DNS answers; fetchMediaOutbound refuses redirects and bounds the entire download.
 */
import { isLoopbackApiHost, isBlockedExternalApiHostname, FETCH_TIMEOUT_MS } from '@jini-ai/core/net';
import { trimCharsEnd } from '@jini-ai/core/primitives';
import { defaultMediaOutboundMessages, fetchMediaOutbound, requireMediaGuardedFetch, requireMediaHttpClient } from './outbound.js';
import type { MediaOutboundOptions, MediaWireRequestInit } from './outbound.js';

function baseUrlError({ baseUrl }: { baseUrl: string }): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(trimCharsEnd({ text: String(baseUrl), chars: '/' }));
  } catch {
    return 'Invalid baseUrl';
  }
  if (parsed.username || parsed.password) {
    return defaultMediaOutboundMessages.urlCredentialsBlocked;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Only http/https allowed';
  }
  const hostname = parsed.hostname.toLowerCase();
  if (isLoopbackApiHost({ hostname }) || isBlockedExternalApiHostname({ hostname })) {
    return 'Internal IPs blocked';
  }
  return undefined;
}

/** Fetch an asset through the host's guarded client; preserve early URL errors when no client exists. */
export async function assertAndFetchExternalAsset({ url }: { url: string }, { init = {}, ...outbound }: MediaOutboundOptions & { init?: MediaWireRequestInit | undefined } = {}): Promise<Response> {
  // Preserve the early URL diagnostic. DNS vetting belongs to the client that pins the socket,
  // not an independent lookup followed by a fetch that resolves the hostname a second time.
  if (outbound.httpClient === undefined) {
    const error = baseUrlError({ baseUrl: url });
    if (error !== undefined) throw new Error(`blocked download url (${error})`);
  }
  // Downloading an already-generated asset, not waiting on generation — UPLOAD-class (2min).
  return fetchMediaOutbound({ url, timeoutMs: FETCH_TIMEOUT_MS.UPLOAD, httpClient: requireMediaHttpClient(outbound), guardedFetch: requireMediaGuardedFetch(outbound) }, {
    init,
  });
}
