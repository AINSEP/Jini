/**
 * @file The connector hooks: one reads the catalog, one drives installation.
 *
 * Each takes its port as a prop and falls back to `ConnectorUiProvider`'s
 * context. Both keep the request's own identity (`listing.id` or the URL) in
 * their pending state so a card can tell which row is busy.
 */

import { useCallback, useEffect, useState } from 'react';
import type {
  ConnectResult,
  ConnectorCatalogPort,
  ConnectorInstaller,
  ConnectorListing,
  InstalledConnector,
} from '../ports/index.js';
import { useOptionalConnectorUiPorts } from './context.js';

export interface UseConnectorCatalogProps {
  readonly catalog?: ConnectorCatalogPort | undefined;
  readonly initialQuery?: string | undefined;
}

export interface UseConnectorCatalogResult {
  readonly query: string;
  readonly setQuery: (query: string) => void;
  readonly includeCommunity: boolean;
  readonly setIncludeCommunity: (include: boolean) => void;
  readonly listings: readonly ConnectorListing[];
  readonly stale: boolean;
  readonly dropped: number;
  readonly status: 'loading' | 'ready' | 'error';
  readonly error: Error | undefined;
  readonly reload: () => void;
}

function asError({ caught }: { caught: unknown }): Error {
  return caught instanceof Error ? caught : new Error(String(caught));
}

/**
 * Reads one catalog page, reloading when the query or trust filter changes.
 *
 * @throws {Error} When no catalog port is supplied and no provider is mounted.
 * @complexity O(page size) per reload.
 */
export function useConnectorCatalog(props: UseConnectorCatalogProps = {}): UseConnectorCatalogResult {
  const context = useOptionalConnectorUiPorts();
  const catalog = props.catalog ?? context?.catalog;
  if (catalog === undefined) {
    throw new Error('useConnectorCatalog: pass a catalog port or render inside ConnectorUiProvider.');
  }
  const [query, setQuery] = useState(props.initialQuery ?? '');
  const [includeCommunity, setIncludeCommunity] = useState(false);
  const [listings, setListings] = useState<readonly ConnectorListing[]>([]);
  const [stale, setStale] = useState(false);
  const [dropped, setDropped] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<Error | undefined>(undefined);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    catalog.list({ query, includeCommunity }).then(
      (result) => {
        if (!active) return;
        setListings(result.listings);
        setStale(result.stale);
        setDropped(result.dropped);
        setStatus('ready');
        setError(undefined);
      },
      (caught: unknown) => {
        if (!active) return;
        setStatus('error');
        setError(asError({ caught }));
      },
    );
    return () => {
      active = false;
    };
  }, [catalog, query, includeCommunity, reloadToken]);

  return {
    query,
    setQuery,
    includeCommunity,
    setIncludeCommunity,
    listings,
    stale,
    dropped,
    status,
    error,
    reload: useCallback(() => setReloadToken((token) => token + 1), []),
  };
}

export interface UseConnectorInstallerProps {
  readonly installer?: ConnectorInstaller | undefined;
}

export interface LastConnect {
  /** The listing id or URL the result belongs to. */
  readonly targetId: string;
  readonly result: ConnectResult;
}

export interface UseConnectorInstallerResult {
  readonly installed: readonly InstalledConnector[];
  readonly pendingId: string | null;
  readonly lastConnect: LastConnect | undefined;
  readonly error: Error | undefined;
  connect(request: { readonly listing: ConnectorListing } | { readonly url: string }): Promise<ConnectResult>;
  disconnect(id: string): Promise<void>;
  refresh(): void;
}

/**
 * Lists installed connectors and runs connect/disconnect through the installer
 * port, refreshing the list after every successful change.
 *
 * @throws {Error} When no installer port is supplied and no provider is mounted.
 * @complexity O(installed) per refresh.
 */
export function useConnectorInstaller(props: UseConnectorInstallerProps = {}): UseConnectorInstallerResult {
  const context = useOptionalConnectorUiPorts();
  const installer = props.installer ?? context?.installer;
  if (installer === undefined) {
    throw new Error('useConnectorInstaller: pass an installer port or render inside ConnectorUiProvider.');
  }
  const [installed, setInstalled] = useState<readonly InstalledConnector[]>([]);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [lastConnect, setLastConnect] = useState<LastConnect | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let active = true;
    installer.list().then(
      (rows) => {
        if (active) setInstalled(rows);
      },
      (caught: unknown) => {
        if (active) setError(asError({ caught }));
      },
    );
    return () => {
      active = false;
    };
  }, [installer, reloadToken]);

  const connect = useCallback(
    async (request: { readonly listing: ConnectorListing } | { readonly url: string }): Promise<ConnectResult> => {
      const targetId = 'listing' in request ? request.listing.id : request.url;
      setPendingId(targetId);
      try {
        const result = await installer.connect(request);
        setLastConnect({ targetId, result });
        setError(undefined);
        setReloadToken((token) => token + 1);
        return result;
      } catch (caught) {
        setError(asError({ caught }));
        throw caught;
      } finally {
        setPendingId(null);
      }
    },
    [installer],
  );

  const disconnect = useCallback(
    async (id: string): Promise<void> => {
      setPendingId(id);
      try {
        await installer.disconnect(id);
        setError(undefined);
        setReloadToken((token) => token + 1);
      } catch (caught) {
        setError(asError({ caught }));
        throw caught;
      } finally {
        setPendingId(null);
      }
    },
    [installer],
  );

  return {
    installed,
    pendingId,
    lastConnect,
    error,
    connect,
    disconnect,
    refresh: useCallback(() => setReloadToken((token) => token + 1), []),
  };
}
