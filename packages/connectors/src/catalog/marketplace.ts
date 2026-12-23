import type { ConnectorFolderRow, ConnectorListing } from '../ports/index.js';
import { filterListings } from './policy.js';

function sameServer(host: ConnectorListing, row: ConnectorListing): boolean {
  return host.id === row.id || host.name === row.name || (host.remoteUrl !== undefined && host.remoteUrl === row.remoteUrl);
}

/** Host entries first, then verified publishers. */
function rank(row: ConnectorListing): number {
  return (row.source === 'curated' ? 2 : 0) + Number(row.verifiedPublisher);
}

export function marketplaceListings({
  curated = [],
  folder = [],
  registry = [],
  search = '',
}: {
  readonly curated?: readonly ConnectorListing[];
  readonly folder?: readonly ConnectorFolderRow[];
  readonly registry?: readonly ConnectorListing[];
  readonly search?: string;
} = {}): ConnectorListing[] {
  const local = folder.flatMap((row) => 'listing' in row ? [row.listing] : []);
  const officialByName = new Map(curated.map((row) => [row.name, row]));
  const enriched = registry.map((row) => {
    const official = officialByName.get(row.name);
    // A registry version can inherit curated metadata only when it points to the reviewed endpoint.
    if (official !== undefined && row.remoteUrl === official.remoteUrl) {
      return { ...official, version: row.version };
    }
    return row;
  });
  // Host entries win: anything else naming the same server or endpoint is a duplicate.
  const others = [...local, ...enriched].filter((row) => row.source === 'curated' || !curated.some((host) => sameServer(host, row)));
  const listings = filterListings(
    { listings: [...curated, ...others] },
    { includeCommunity: true, allowLocal: true },
  );
  const query = search.trim().toLowerCase();
  const registryMatches = new Set(registry.map((row) => row.name));
  return listings.filter((row) => registryMatches.has(row.name) ||
    [row.name, row.title, row.description].some((value) => value.toLowerCase().includes(query)))
    .sort((a, b) => rank(b) - rank(a));
}
