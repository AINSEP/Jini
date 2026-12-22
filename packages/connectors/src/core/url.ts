/**
 * @file The one connector URL rule: a connector endpoint is https, nothing else.
 *
 * It lives in the shared core because both the catalog (a pasted URL becomes a
 * listing) and the MCP adapter (a connect request may carry only a URL) must
 * apply exactly the same rule; two copies would eventually disagree about the
 * one thing that decides whether a credential can travel to that endpoint.
 */

import { ConnectorError } from './errors.js';
import type { ConnectorListing } from '../ports/index.js';

/**
 * Parses and validates an absolute https connector URL.
 *
 * @param url - Raw caller input, trimmed before parsing.
 * @returns The parsed URL, so callers never re-parse.
 * @throws {ConnectorError} `CONNECTOR_INVALID_URL` when it is not an absolute
 *   https URL or contains embedded credentials.
 * @complexity O(n) in the URL length.
 */
export function assertConnectorHttpsUrl(
  { url }: { readonly url: string },
  { allowPlainHttp = false }: { readonly allowPlainHttp?: boolean } = {},
): URL {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ConnectorError({
      code: 'CONNECTOR_INVALID_URL',
      message: 'connector endpoint must be an absolute HTTPS URL',
    });
  }
  // The only exception is one the host approved for this address.
  if (parsed.protocol !== 'https:' && !(allowPlainHttp && parsed.protocol === 'http:')) {
    throw new ConnectorError({
      code: 'CONNECTOR_INVALID_URL',
      message: `connector endpoint '${displayConnectorEndpoint({ url: parsed.href }) ?? 'URL'}' must use https`,
    });
  }
  // Authentication belongs to the host's credential port.
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ConnectorError({
      code: 'CONNECTOR_INVALID_URL',
      message: 'connector endpoint must not contain embedded credentials',
    });
  }
  return parsed;
}

/** The endpoint label for approval, diagnostics and discovery. */
export function displayConnectorEndpoint({ url }: { url: string | undefined }): string | undefined {
  if (url === undefined || !URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  // Opaque schemes can carry their entire payload in pathname.
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
  return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname);
}

/** Apply connector endpoint policy at catalog and installation boundaries. */
export function normalizeConnectorEndpoint(listing: ConnectorListing): ConnectorListing {
  if (listing.transport === 'local') return listing;
  const parsed = assertConnectorHttpsUrl({ url: listing.remoteUrl ?? '' });
  return { ...listing, remoteUrl: parsed.href };
}
