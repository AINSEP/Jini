import type { ConnectorFolderRow, ConnectorListing } from '../ports/index.js';
import { curatedConnectors } from './curated.js';
import { filterListings } from './policy.js';

export function marketplaceListings({
  folder = [],
  registry = [],
  search = '',
}: {
  readonly folder?: readonly ConnectorFolderRow[];
  readonly registry?: readonly ConnectorListing[];
  readonly search?: string;
} = {}): ConnectorListing[] {
  const local = folder.flatMap((row) => 'listing' in row ? [row.listing] : []);
  const officialByName = new Map(curatedConnectors.map((row) => [row.name, row]));
  const enriched = registry.map((row) => {
    const official = officialByName.get(row.name);
    // A registry version can inherit curated metadata only when it points to the reviewed endpoint.
    if (official !== undefined && row.remoteUrl === official.remoteUrl) {
      return { ...official, version: row.version };
    }
    return row;
  });
  const listings = filterListings(
    { listings: [...curatedConnectors, ...local, ...enriched] },
    { includeCommunity: true, allowLocal: true },
  );
  const query = search.trim().toLowerCase();
  const registryMatches = new Set(registry.map((row) => row.name));
  return listings.filter((row) => registryMatches.has(row.name) ||
    [row.name, row.title, row.description].some((value) => value.toLowerCase().includes(query)))
    .sort((a, b) => Number(b.verifiedPublisher) - Number(a.verifiedPublisher));
}
