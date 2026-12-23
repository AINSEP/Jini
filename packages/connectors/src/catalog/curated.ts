/**
 * @file Host-curated listings: built from host configuration and merged over the registry.
 *
 * A curated entry is the host's own reviewed catalog row. It wins on an id
 * clash because the host vouched for that exact id; registry order is otherwise
 * preserved so a page does not reshuffle when curated entries are added.
 * No vendor is built in: a host passes the entries it wants to offer.
 */

import { ConnectorError } from '../core/errors.js';
import { normalizeConnectorEndpoint } from '../core/url.js';
import type { ConnectorListing } from '../ports/index.js';
import { previewConnectorValue, type ConnectorFilePreview } from './connector-file.js';

function entryName(entry: unknown): string {
  if (typeof entry !== 'object' || entry === null) return 'unnamed';
  const { name, mcpServers } = entry as { name?: unknown; mcpServers?: unknown };
  if (typeof name === 'string') return name;
  return typeof mcpServers === 'object' && mcpServers !== null ? Object.keys(mcpServers).join(', ') : 'unnamed';
}

// A stated auth mode is used as given; an unstated one is left for the installer to ask the server.
function curatedListing({ listing }: ConnectorFilePreview, verified: boolean): ConnectorListing {
  return { ...listing, source: 'curated', verifiedPublisher: verified };
}

function curatedEntry(entry: unknown, index: number, verified: boolean): ConnectorListing[] {
  try {
    return previewConnectorValue(entry).map((preview) => curatedListing(preview, verified));
  } catch (cause) {
    if (!(cause instanceof ConnectorError)) throw cause;
    throw new ConnectorError({
      code: cause.code,
      message: `Connector entry ${index + 1} ("${entryName(entry)}"): ${cause.message}`,
      cause,
    });
  }
}

/**
 * Pass only definitions the host ships itself: files a person adds belong to the
 * folder port, whose listings stay unverified.
 *
 * @param entries - MCP `server.json` objects and/or `{ mcpServers }` client blocks.
 *   An entry states its auth with `_meta['ai.jini/auth']` (`auth` in a client block).
 * @param verified - Whether the host vouches for these publishers; defaults to true.
 * @returns One `curated` listing per server, in the supplied order.
 * @throws ConnectorError naming the entry that is not a valid server definition.
 * @complexity O(n) in the number of servers.
 */
export function curatedFromConfig(
  { entries }: { entries: readonly unknown[] },
  { verified = true }: { verified?: boolean } = {},
): ConnectorListing[] {
  return entries.flatMap((entry, index) => curatedEntry(entry, index, verified));
}

/**
 * `curatedFromConfig` for a page: a bad entry is reported instead of thrown, so
 * it cannot hide the good ones.
 *
 * @returns The readable listings, and one typed error naming each entry that was not.
 * @complexity O(n) in the number of servers.
 */
export function readCuratedConfig(
  { entries }: { entries: readonly unknown[] },
  { verified = true }: { verified?: boolean } = {},
): { listings: ConnectorListing[]; problems: ConnectorError[] } {
  const listings: ConnectorListing[] = [];
  const problems: ConnectorError[] = [];
  entries.forEach((entry, index) => {
    try {
      listings.push(...curatedEntry(entry, index, verified));
    } catch (cause) {
      if (!(cause instanceof ConnectorError)) throw cause;
      problems.push(cause);
    }
  });
  return { listings, problems };
}

/**
 * @param registry - Registry-sourced listings, in registry order.
 * @param curated - Host-supplied listings; their `source` is always `curated`.
 * @returns Registry listings with clashing ids replaced by curated rows, then
 *   curated rows the registry did not have, in their supplied order.
 * @complexity O(n + m) in the listing counts.
 */
export function mergeCurated({
  registry,
  curated,
}: {
  registry: readonly ConnectorListing[];
  curated: readonly ConnectorListing[];
}): ConnectorListing[] {
  const curatedById = new Map(curated.map((listing) => [listing.id, normalizeConnectorEndpoint({ ...listing, source: 'curated' })]));
  const merged = registry.map((listing) => curatedById.get(listing.id) ?? listing);
  const registryIds = new Set(registry.map((listing) => listing.id));
  for (const [id, listing] of curatedById) {
    if (!registryIds.has(id)) merged.push(listing);
  }
  return merged;
}
