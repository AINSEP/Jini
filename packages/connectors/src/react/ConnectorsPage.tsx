/**
 * @file The connector browser: search, trust filter, paste-a-URL, and a grid of
 * cards whose state follows the installer.
 *
 * Ports and strings are props or context ports; this file owns only the wiring
 * between the hooks and the cards. The sections are separate small components
 * so no one function carries the whole screen.
 */

import type { SaveConnectorFiles } from '../catalog/connector-file.js';
import { AddConnectorDialog } from './AddConnectorDialog.js';
import { Marketplace, type MarketplaceProps } from './Marketplace.js';
import { useId, useState, type FormEvent } from 'react';
import { connectorServerId } from '../core/server-id.js';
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
  type UseConnectorCatalogResult,
  type UseConnectorInstallerResult,
} from './hooks.js';

export interface ConnectorsPageProps {
  readonly catalog?: ConnectorCatalogPort | undefined;
  readonly installer?: ConnectorInstaller | undefined;
  readonly copy?: ConnectorsCopy | undefined;
  readonly marketplace?: MarketplaceProps;
  readonly saveConnectorFiles?: SaveConnectorFiles;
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

function hasListingIdentity(row: InstalledConnector, listing: ConnectorListing, expectedId: string, serverId: string | undefined): boolean {
  // Host-provided ownership takes precedence over a derived or legacy server ID.
  if (row.listingId !== undefined) return row.listingId === listing.id;
  return row.id === serverId || row.id === expectedId || row.id === listing.id;
}

function findInstalled(listing: ConnectorListing, rows: readonly InstalledConnector[], serverId: string | undefined): InstalledConnector | undefined {
  const expectedId = connectorServerId({
    listingId: listing.id,
    ...(listing.source === 'url' && listing.remoteUrl !== undefined ? { endpoint: listing.remoteUrl } : {}),
  });
  return rows.find((row) => hasListingIdentity(row, listing, expectedId, serverId) && matchesListingTransport(row, listing));
}

function matchesListingTransport(row: InstalledConnector, listing: ConnectorListing): boolean {
  if (row.transport !== listing.transport) return false;
  if (listing.transport === 'local') return true;
  // A stored connection can keep the same ID when the catalog endpoint changes.
  const endpoint = listing.remoteUrl;
  if (endpoint === undefined || row.url === null) return false;
  return row.url === endpoint || (URL.canParse(endpoint) && row.url === new URL(endpoint).href);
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

function resultForListing(id: string, installer: UseConnectorInstallerResult): ConnectResult | undefined {
  const latest = installer.lastConnect;
  return installer.connectResults?.get(id) ?? (latest?.targetId === id ? latest.result : undefined);
}

/** Resolves each card using only its own in-flight result or persisted connection identity. */
function resolveCard(listing: ConnectorListing, installer: UseConnectorInstallerResult): CardResolution {
  const result = resultForListing(listing.id, installer);
  const serverId = result?.serverId ?? installer.connectionIds?.get(listing.id);
  const match = findInstalled(listing, installer.installed, serverId);
  const pending = installer.pendingIds ?? new Set([installer.pendingId]);
  // Disconnect is keyed by the installed connection, while connect is keyed by the listing.
  if (pending.has(listing.id) || (match !== undefined && pending.has(match.id))) return { state: 'connecting' };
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
  onChange,
  onSubmit,
}: {
  copy: ConnectorsCopy;
  url: string;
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
    </>
  );
}

function ConnectorsGrid({
  catalog,
  installer,
  copy,
  showSource = false,
}: {
  catalog: Pick<UseConnectorCatalogResult, 'listings' | 'status'>;
  showSource?: boolean;
  installer: UseConnectorInstallerResult;
  copy: ConnectorsCopy;
}) {
  if (catalog.status === 'loading') return <p className="jini-connectors-page__status">{copy.loadingState}</p>;
  if (catalog.status === 'error') return <p className="jini-connectors-page__error" role="alert">{copy.errorState}</p>;
  if (catalog.listings.length === 0) return <p className="jini-connectors-page__empty">{copy.emptyState}</p>;
  return (
    <div className="jini-connectors-grid">
      {catalog.listings.map((listing) => {
        const card = resolveCard(listing, installer);
        return (
          <ConnectorCard
            key={listing.id}
            listing={listing}
            showSource={showSource}
            copy={copy}
            state={card.state}
            installedId={card.installedId}
            authUrl={card.authUrl}
            onConnect={(item) => {
              void installer.connect({ listing: item }).catch(() => undefined);
            }}
            onDisconnect={(id) => {
              void installer.disconnect(id).catch(() => undefined);
            }}
          />
        );
      })}
    </div>
  );
}

function UrlConnectStatus({ installer, copy }: { installer: UseConnectorInstallerResult; copy: ConnectorsCopy }) {
  const pending = installer.urlConnect;
  if (pending === undefined) return null;
  if (pending.result.status === 'connected') return <p role="status">{copy.connectedStatus}</p>;
  // Only a sign-in result can carry a link.
  const authUrl = pending.result.status === 'needs_auth' ? pending.result.authUrl : undefined;
  const busy = installer.pendingIds?.has(pending.targetId) ?? false;
  const resume = () => { void installer.connect({ url: pending.targetId }).catch(() => undefined); };
  return (
    <div className="jini-connectors-page__url-status">
      {authUrl === undefined ? null : (
        <a href={authUrl} target="_blank" rel="noreferrer noopener">{copy.needsAuthStatus}</a>
      )}
      <button type="button" disabled={busy} onClick={resume}>
        {authUrl === undefined ? copy.needsAuthStatus : (copy.checkSignInAction ?? 'Check sign-in status')}
      </button>
    </div>
  );
}

function InstallerAlert({ installer, copy }: { installer: UseConnectorInstallerResult; copy: ConnectorsCopy }) {
  const failure = installer.failure;
  if (failure === undefined) return null;
  const message = failure.code === 'CONNECTOR_INVALID_URL' ? copy.invalidUrl : failure.message;
  return (
    <div className="jini-connectors-page__error" role="alert">
      <span>{message}</span>{' '}
      <code>{failure.code}</code>{' '}
      <button type="button" onClick={installer.refresh}>{copy.retryAction ?? 'Retry'}</button>
    </div>
  );
}

const pageTabs = [
  { id: 'connectors', label: 'Connectors' },
  { id: 'marketplace', label: 'Marketplace' },
] as const;
type PageTab = (typeof pageTabs)[number]['id'];

function ConnectorTabs({ panelId, tab, setTab }: {
  panelId: string;
  tab: PageTab;
  setTab: (tab: PageTab) => void;
}) {
  return (
    <div role="tablist" aria-label="Connector views">
      {pageTabs.map(({ id, label }, index) => (
        <button
          key={id}
          id={`${panelId}-${id}`}
          type="button"
          role="tab"
          aria-selected={id === tab}
          tabIndex={id === tab ? 0 : -1}
          aria-controls={panelId}
          onClick={() => setTab(id)}
          onKeyDown={(event) => {
            const destinations = { ArrowLeft: 1 - index, ArrowRight: 1 - index, Home: 0, End: 1 };
            const target = pageTabs[destinations[event.key as keyof typeof destinations]];
            // Only tab navigation keys should move focus and activate a different panel.
            if (target === undefined) return;
            event.preventDefault();
            setTab(target.id);
            event.currentTarget.ownerDocument.getElementById(`${panelId}-${target.id}`)?.focus();
          }}
        >{label}</button>
      ))}
    </div>
  );
}

function requirePageCopy(copy: ConnectorsCopy | undefined): ConnectorsCopy {
  // Standalone consumers must supply the same required copy as provider consumers.
  if (copy === undefined) throw new Error('ConnectorsPage: pass copy or render inside ConnectorUiProvider.');
  return copy;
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
  const copy = requirePageCopy(props.copy ?? context?.copy);
  const catalog = useCatalogHook({ catalog: props.catalog });
  const installer = useInstallerHook({ installer: props.installer });
  const [url, setUrl] = useState('');
  const [tab, setTab] = useState<PageTab>('connectors');
  const panelId = useId();

  const submitUrl = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = url.trim();
    if (trimmed === '') return;
    void installer.connect({ url: trimmed }).then(
      () => setUrl(''),
      () => undefined,
    );
  };

  return (
    <section className="jini-connectors-page">
      <ConnectorsHeader copy={copy} />
      <ConnectorTabs panelId={panelId} tab={tab} setTab={setTab} />
      {props.saveConnectorFiles === undefined ? null : <AddConnectorDialog save={props.saveConnectorFiles} />}
      <InstallerAlert installer={installer} copy={copy} />
      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${tab}`}>
        {tab === 'marketplace' ? (
          <Marketplace {...props.marketplace} copy={copy} renderListings={(listings) => (
            <ConnectorsGrid catalog={{ status: 'ready', listings }} installer={installer} copy={copy} showSource />
          )} />
        ) : (
          <>
            <ConnectorsControls catalog={catalog} copy={copy} />
            {props.saveConnectorFiles === undefined
              ? <ConnectorsUrlForm copy={copy} url={url} onChange={setUrl} onSubmit={submitUrl} />
              : null}
            <UrlConnectStatus installer={installer} copy={copy} />
            <ConnectorsGrid catalog={catalog} installer={installer} copy={copy} />
          </>
        )}
      </div>
    </section>
  );
}
