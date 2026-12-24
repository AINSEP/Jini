/** @file Looks up, by catalog name, the listings of stored connections the loaded page does not describe. */

import { useEffect, useMemo, useState } from 'react';
import type { ConnectorCatalogPort, ConnectorListing } from '../ports/index.js';
import { describesRow } from './card-resolution.js';
import type { UseConnectorCatalogResult, UseConnectorInstallerResult } from './hooks.js';

export interface UseSavedListingsProps {
  readonly port: ConnectorCatalogPort | undefined;
  readonly page: UseConnectorCatalogResult;
  readonly curated?: readonly ConnectorListing[] | undefined;
  readonly installer: UseConnectorInstallerResult;
}

/**
 * Asks the catalog once per stored connection that carries a catalog name and is missing from the
 * curated and loaded listings. A connection id is never sent: it names no catalog entry, and it can
 * identify a private server. A failed lookup adds nothing, so that row keeps what it already shows.
 *
 * @complexity O(installed x listings) per change.
 */
export function useSavedListings({ port, page, curated, installer }: UseSavedListingsProps): readonly ConnectorListing[] {
  const cache = useMemo(() => ({ port, asked: new Set<string>(), found: [] as ConnectorListing[] }), [port]);
  const [, setRevision] = useState(0);
  const { installed } = installer;

  useEffect(() => {
    // Until the page arrives every row looks missing.
    if (cache.port === undefined || page.status === 'loading') return;
    const listings = [...(curated ?? []), ...page.listings, ...cache.found];
    for (const row of installed) {
      const id = row.listingId;
      if (id === undefined || cache.asked.has(id) || listings.some((listing) => describesRow(listing, row, installer))) continue;
      cache.asked.add(id);
      const { port: asked } = cache;
      void Promise.resolve().then(() => asked.find({ id })).then(
        (listing) => {
          if (listing === undefined) return;
          cache.found = [...cache.found, listing];
          setRevision((revision) => revision + 1);
        },
        () => undefined,
      );
    }
  }, [cache, page.status, page.listings, curated, installed, installer]);

  return cache.found;
}
