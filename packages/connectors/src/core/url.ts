/**
 * @file The one connector URL rule: a connector endpoint is https, nothing else.
 *
 * It lives in the shared core because both the catalog (a pasted URL becomes a
 * listing) and the MCP adapter (a connect request may carry only a URL) must
 * apply exactly the same rule; two copies would eventually disagree about the
 * one thing that decides whether a credential can travel to that endpoint.
 */

import { ConnectorError } from './errors.js';

/**
 * Parses and validates an absolute https connector URL.
 *
 * @param url - Raw caller input, trimmed before parsing.
 * @returns The parsed URL, so callers never re-parse.
 * @throws {ConnectorError} `CONNECTOR_INVALID_URL` when it is not an absolute
 *   https URL; the message quotes the submitted value.
 * @complexity O(n) in the URL length.
 */
export function assertConnectorHttpsUrl({ url }: { readonly url: string }): URL {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ConnectorError({
      code: 'CONNECTOR_INVALID_URL',
      message: `connector URL '${trimmed}' is not an absolute URL`,
    });
  }
  if (parsed.protocol !== 'https:') {
    throw new ConnectorError({
      code: 'CONNECTOR_INVALID_URL',
      message: `connector URL '${trimmed}' must use https`,
    });
  }
  return parsed;
}
