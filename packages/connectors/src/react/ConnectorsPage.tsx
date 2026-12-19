/**
 * @file The connector browser: search, trust filter, paste-a-URL, and a grid of
 * cards whose state follows the installer.
 *
 * Ports and strings are props or context ports; this file owns only the wiring
 * between the hooks and the cards. The sections are separate small components
 * so no one function carries the whole screen.
 */

import { useId, useState, type FormEvent } from 'react';
import { connectorServerId } from '../core/server-id.js';
import { ConnectorError } from '../core/errors.js';
import type {
  ConnectResult,
  ConnectorCatalogPort,
  ConnectorInstaller,
  ConnectorListing,
  ConnectorsCopy,
  InstalledConnector,
} from '../ports/index.js';
import { ConnectorCard, type ConnectorCardState } from './ConnectorCard.js';
import { useOptionalConnectorUiPorts } from './context.js';
import {
  useConnectorCatalog,
  useConnectorInstaller,
  type LastConnect,
  type UseConnectorCatalogResult,
  type UseConnectorInstallerResult,
} from './hooks.js';

export interface ConnectorsPageProps {
  readonly catalog?: ConnectorCatalogPort | undefined;
  readonly installer?: ConnectorInstaller | undefined;
  readonly copy?: ConnectorsCopy | undefined;
}

/**
 * The hook-injection seam: every custom hook a component calls arrives as a
 * prop defaulted to the real one (owner rule 2026-11-16). Hosts normally omit
 * these; tests may supply their own.
 */
export interface ConnectorsPageHookInjection {
  readonly useCatalogHook?: typeof useConnectorCatalog;
  readonly useInstallerHook?: typeof useConnectorInstaller;
  readonly usePortsHook?: typeof useOptionalConnectorUiPorts;
}

interface CardResolution {
  readonly state: ConnectorCardState;
  readonly installedId?: string;
  readonly authUrl?: string;
}

function isPending({ listing, pendingId }: { listing: ConnectorListing; pendingId: string | null }): boolean {
  return pendingId === listing.id || (listing.remoteUrl !== undefined && pendingId === listing.remoteUrl);
}

function findInstalled({
  listing,
  installed,
  serverId,
}: {
  listing: ConnectorListing;
  installed: readonly InstalledConnector[];
  serverId: string | undefined;
}): InstalledConnector | undefined {
  const expectedId = serverId ?? connectorServerId({ listingId: listing.id });
  const url = listing.remoteUrl;
  const endpoint = url !== undefined && URL.canParse(url) ? new URL(url).href : undefined;
  const matches = installed.filter((item) => {
    if (item.transport !== listing.transport) return false;
    if (listing.transport === 'local') return item.id === listing.id || item.id === expectedId;
    return endpoint !== undefined && (item.url === url || item.url === endpoint);
  });
  return matches.find((item) => item.id === expectedId) ?? matches.find((item) => item.id === listing.id)
    ?? (matches.length === 1 ? matches[0] : undefined);
}

function matchesLastConnect({ listing, lastConnect }: { listing: ConnectorListing; lastConnect: LastConnect | undefined }): boolean {
  return lastConnect !== undefined && (lastConnect.targetId === listing.id || lastConnect.targetId === listing.remoteUrl);
}

// A sign-in URL belongs only to the request that created or resumed the matching connection.
export function connectorAuthCard(match: InstalledConnector | undefined, result: ConnectResult | undefined): CardResolution {
  const authUrl = result?.status === 'needs_auth' && (match === undefined || match.id === result.serverId)
    ? result.authUrl
    : undefined;
  return {
    state: 'needs_auth',
    ...(match === undefined ? {} : { installedId: match.id }),
    ...(authUrl === undefined ? {} : { authUrl }),
  };
}

// Prefer the persisted connection, while keeping a successful new connection visible before refresh.
export function settledConnectorCard(match: InstalledConnector | undefined, result: ConnectResult | undefined): CardResolution {
  // Persisted availability takes precedence over a transient connection result.
  if (match !== undefined) {
    return match.status === 'needs_auth'
      ? connectorAuthCard(match, result)
      : { state: match.status, installedId: match.id };
  }
  if (result === undefined) return { state: 'idle' };
  if (result.status === 'disabled') return { state: 'disabled', installedId: result.serverId };
  if (result.status === 'connected') return { state: 'connected' };
  return connectorAuthCard(undefined, result);
}

/**
 * Which row (if any) an installed connector or the last connect belongs to.
 * A stored connection is matched by endpoint or local connection id; the last
 * result by the id or URL the call was made with.
 *
 * @complexity O(installed) per card.
 */
function resolveCard({
  listing,
  installed,
  pendingId,
  lastConnect,
}: {
  listing: ConnectorListing;
  installed: readonly InstalledConnector[];
  pendingId: string | null;
  lastConnect: LastConnect | undefined;
}): CardResolution {
  if (isPending({ listing, pendingId })) return { state: 'connecting' };
  const result = matchesLastConnect({ listing, lastConnect }) ? lastConnect?.result : undefined;
  const match = findInstalled({ listing, installed, serverId: result?.serverId });
  return settledConnectorCard(match, result);
}

function ConnectorsHeader({ copy }: { copy: ConnectorsCopy }) {
  return (
    <header className="jini-connectors-page__header">
      <h2 className="jini-connectors-page__title">{copy.pageTitle}</h2>
      <a className="jini-connectors-page__settings" href={copy.settingsLink}>{copy.settingsLabel}</a>
    </header>
  );
}

function ConnectorsControls({ catalog, copy }: { catalog: UseConnectorCatalogResult; copy: ConnectorsCopy }) {
  return (
    <div className="jini-connectors-page__controls">
      <input
        type="search"
        className="jini-connectors-page__search"
        value={catalog.query}
        onChange={(event) => catalog.setQuery(event.target.value)}
        placeholder={copy.searchPlaceholder}
        aria-label={copy.searchPlaceholder}
      />
      <label className="jini-connectors-page__community">
        <input
          type="checkbox"
          checked={catalog.includeCommunity}
          onChange={(event) => catalog.setIncludeCommunity(event.target.checked)}
        />
        {copy.showCommunityLabel}
      </label>
    </div>
  );
}

function ConnectorsUrlForm({
  copy,
  url,
  urlError,
  onChange,
  onSubmit,
}: {
  copy: ConnectorsCopy;
  url: string;
  urlError: string | undefined;
  onChange: (url: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const urlInputId = useId();
  return (
    <>
      <form className="jini-connectors-page__url" onSubmit={onSubmit}>
        <label htmlFor={urlInputId}>{copy.pasteUrlLabel}</label>
        <input
          id={urlInputId}
          className="jini-connectors-page__url-input"
          value={url}
          onChange={(event) => onChange(event.target.value)}
          placeholder={copy.urlPlaceholder}
        />
        <button type="submit" className="jini-connectors-page__url-submit">{copy.connectAction}</button>
      </form>
      {urlError === undefined ? null : <p className="jini-connectors-page__error" role="alert">{urlError}</p>}
    </>
  );
}

function ConnectorsGrid({
  catalog,
  installer,
  copy,
}: {
  catalog: UseConnectorCatalogResult;
  installer: UseConnectorInstallerResult;
  copy: ConnectorsCopy;
}) {
  if (catalog.status === 'loading') return <p className="jini-connectors-page__status">{copy.loadingState}</p>;
  if (catalog.status === 'error') return <p className="jini-connectors-page__error" role="alert">{copy.errorState}</p>;
  if (catalog.listings.length === 0) return <p className="jini-connectors-page__empty">{copy.emptyState}</p>;
  return (
    <div className="jini-connectors-grid">
      {catalog.listings.map((listing) => {
        const card = resolveCard({
          listing,
          installed: installer.installed,
          pendingId: installer.pendingId,
          lastConnect: installer.lastConnect,
        });
        return (
          <ConnectorCard
            key={listing.id}
            listing={listing}
            copy={copy}
            state={card.state}
            installedId={card.installedId}
            authUrl={card.authUrl}
            onConnect={(item) => {
              void installer.connect({ listing: item });
            }}
            onDisconnect={(id) => {
              void installer.disconnect(id);
            }}
          />
        );
      })}
    </div>
  );
}

/**
 * @throws {Error} When `copy` is neither passed nor provided by context.
 * @complexity O(listings × installed) per render.
 */
export function ConnectorsPage({
  useCatalogHook = useConnectorCatalog,
  useInstallerHook = useConnectorInstaller,
  usePortsHook = useOptionalConnectorUiPorts,
  ...props
}: ConnectorsPageProps & ConnectorsPageHookInjection = {}) {
  const context = usePortsHook();
  const copy = props.copy ?? context?.copy;
  if (copy === undefined) {
    throw new Error('ConnectorsPage: pass copy or render inside ConnectorUiProvider.');
  }
  const catalog = useCatalogHook({ catalog: props.catalog });
  const installer = useInstallerHook({ installer: props.installer });
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | undefined>(undefined);

  const submitUrl = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = url.trim();
    if (trimmed === '') return;
    setUrlError(undefined);
    void installer.connect({ url: trimmed }).then(
      () => setUrl(''),
      (caught: unknown) => {
        setUrlError(caught instanceof ConnectorError && caught.code === 'CONNECTOR_INVALID_URL' ? copy.invalidUrl : copy.errorState);
      },
    );
  };

  return (
    <section className="jini-connectors-page">
      <ConnectorsHeader copy={copy} />
      <ConnectorsControls catalog={catalog} copy={copy} />
      <ConnectorsUrlForm copy={copy} url={url} urlError={urlError} onChange={setUrl} onSubmit={submitUrl} />
      <ConnectorsGrid catalog={catalog} installer={installer} copy={copy} />
    </section>
  );
}
