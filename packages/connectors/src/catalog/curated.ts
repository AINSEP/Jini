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
import { previewConnectorValue } from './connector-file.js';

function entryName(entry: unknown): string {
  if (typeof entry !== 'object' || entry === null) return 'unnamed';
  const { name, mcpServers } = entry as { name?: unknown; mcpServers?: unknown };
  if (typeof name === 'string') return name;
  return typeof mcpServers === 'object' && mcpServers !== null ? Object.keys(mcpServers).join(', ') : 'unnamed';
}

function curatedListing(listing: ConnectorListing): ConnectorListing {
  // A reviewed remote that asks for no headers signs people in through the server itself.
  const auth = listing.transport === 'remote' && listing.auth === 'none' ? 'oauth' : listing.auth;
  return { ...listing, auth, source: 'curated', verifiedPublisher: true };
}

function curatedEntry(entry: unknown, index: number): ConnectorListing[] {
  try {
    return previewConnectorValue(entry).map(({ listing }) => curatedListing(listing));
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
 * @param entries - MCP `server.json` objects and/or `{ mcpServers }` client blocks.
 * @returns One `curated`, verified listing per server, in the supplied order.
 * @throws ConnectorError naming the entry that is not a valid server definition.
 * @complexity O(n) in the number of servers.
 */
export function curatedFromConfig({ entries }: { entries: readonly unknown[] }): ConnectorListing[] {
  return entries.flatMap(curatedEntry);
}

/**
 * @file Host-curated listings merged over the registry.
 *
 * A curated entry is the host's own reviewed catalog row. It wins on an id
 * clash because the host vouched for that exact id; registry order is otherwise
 * preserved so a page does not reshuffle when curated entries are added.
 */

import composio from '../../connectors/composio.json' with { type: 'json' };
import linear from '../../connectors/linear.json' with { type: 'json' };
import notion from '../../connectors/notion.json' with { type: 'json' };
import { normalizeEntry } from './normalize.js';
import { normalizeConnectorEndpoint } from '../core/url.js';
import type { ConnectorListing } from '../ports/index.js';

export const curatedConnectors: readonly ConnectorListing[] = [notion, linear, composio].map((entry) => ({
  ...normalizeEntry({ entry }),
  auth: 'oauth',
  source: 'curated',
  verifiedPublisher: true,
}));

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
