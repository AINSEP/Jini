/**
 * @file Host-curated listings merged over the registry.
 *
 * A curated entry is the host's own reviewed catalog row. It wins on an id
 * clash because the host vouched for that exact id; registry order is otherwise
 * preserved so a page does not reshuffle when curated entries are added.
 */

import { normalizeConnectorEndpoint } from '../core/url.js';
import type { ConnectorListing } from '../ports/index.js';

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
