/**
 * @file Builds a connector listing for a pasted URL.
 *
 * A URL is not a registry entry: nothing vouches for it. The listing is marked
 * unverified and sourced `url` so the UI can say so, and its id is derived from
 * the host and path so the same endpoint keeps the same id across calls (and so
 * the MCP adapter can slug it into a stable connection id).
 */

import type { ConnectorListing } from '../ports/index.js';
import { assertConnectorHttpsUrl } from './url.js';

/**
 * @param url - An absolute https URL.
 * @returns A remote listing with `source: 'url'`, `verifiedPublisher: false`,
 *   no auth scheme (nothing is known about it yet) and the host as publisher.
 * @throws {ConnectorError} `CONNECTOR_INVALID_URL` for anything but https.
 * @complexity O(n) in the URL length.
 */
export function connectorListingFromUrl(
  { url }: { readonly url: string },
  options: { readonly allowPlainHttp?: boolean } = {},
): ConnectorListing {
  const parsed = assertConnectorHttpsUrl({ url }, options);
  const name = `${parsed.hostname}${parsed.pathname}`.replace(/\/+$/, '');
  return {
    id: `url:${name}`,
    name,
    publisher: parsed.hostname,
    title: parsed.hostname,
    description: '',
    version: '0.0.0',
    transport: 'remote',
    remoteUrl: parsed.toString(),
    auth: 'unknown',
    requiredHeaders: [],
    verifiedPublisher: false,
    source: 'url',
  };
}
