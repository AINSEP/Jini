/**
 * @file The catalog's public URL-listing entry.
 *
 * The rule itself is shared (`src/core/listing-from-url.ts`) because the MCP
 * adapter also accepts a URL-only connect request and must not apply a second,
 * drifting copy of the https check.
 */

import { connectorListingFromUrl } from '../core/listing-from-url.js';
import type { ConnectorListing } from '../ports/index.js';

/**
 * @throws {ConnectorError} `CONNECTOR_INVALID_URL` for anything but an
 *   absolute https URL.
 * @complexity O(n) in the URL length.
 */
export function listingFromUrl({ url }: { readonly url: string }): ConnectorListing {
  return connectorListingFromUrl({ url });
}
