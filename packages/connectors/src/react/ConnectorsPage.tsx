/**
 * @file The connector browser: search, trust filter, paste-a-URL, and a grid of
 * cards whose state follows the installer.
 *
 * Ports and strings are props or context ports; this file owns only the wiring
 * between the hooks and the cards.
 */

import { useId, useState, type FormEvent } from 'react';
import { ConnectorError } from '../core/errors.js';
import type {
  ConnectorCatalogPort,
  ConnectorInstaller,
  ConnectorListing,
  ConnectorsCopy,
  InstalledConnector,
} from '../ports/index.js';
import { ConnectorCard, type ConnectorCardState } from './ConnectorCard.js';
import { useOptionalConnectorUiPorts } from './context.js';
import { useConnectorCatalog, useConnectorInstaller, type LastConnect } from './hooks.js';

export interface ConnectorsPageProps {
  readonly catalog?: ConnectorCatalogPort | undefined;
  readonly installer?: ConnectorInstaller | undefined;
  readonly copy?: ConnectorsCopy | undefined;
}

interface CardResolution {
  readonly state: ConnectorCardState;
  readonly installedId?: string;
  readonly authUrl?: string;
}

/**
 * Which row (if any) an installed connector or the last connect belongs to.
 * A stored connection is matched by remote URL first, then by title; the last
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
  if (pendingId === listing.id || (listing.remoteUrl !== undefined && pendingId === listing.remoteUrl)) {
    return { state: 'connecting' };
  }
  const match = installed.find(
    (item) => (listing.remoteUrl !== undefined && item.url === listing.remoteUrl) || item.title === listing.title,
  );
  if (match !== undefined) {
    return { state: match.status === 'needs_auth' ? 'needs_auth' : 'connected', installedId: match.id };
  }
  if (lastConnect !== undefined && (lastConnect.targetId === listing.id || lastConnect.targetId === listing.remoteUrl)) {
    return {
      state: lastConnect.result.status === 'needs_auth' ? 'needs_auth' : 'connected',
      ...(lastConnect.result.authUrl === undefined ? {} : { authUrl: lastConnect.result.authUrl }),
    };
  }
  return { state: 'idle' };
}

/**
 * @throws {Error} When `copy` is neither passed nor provided by context.
 * @complexity O(listings × installed) per render.
 */
export function ConnectorsPage(props: ConnectorsPageProps = {}) {
  const context = useOptionalConnectorUiPorts();
  const copy = props.copy ?? context?.copy;
  if (copy === undefined) {
    throw new Error('ConnectorsPage: pass copy or render inside ConnectorUiProvider.');
  }
  const catalog = useConnectorCatalog({ catalog: props.catalog });
  const installer = useConnectorInstaller({ installer: props.installer });
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const urlInputId = useId();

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
      <header className="jini-connectors-page__header">
        <h2 className="jini-connectors-page__title">{copy.pageTitle}</h2>
        <a className="jini-connectors-page__settings" href={copy.settingsLink}>{copy.settingsLabel}</a>
      </header>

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

      <form className="jini-connectors-page__url" onSubmit={submitUrl}>
        <label htmlFor={urlInputId}>{copy.pasteUrlLabel}</label>
        <input
          id={urlInputId}
          className="jini-connectors-page__url-input"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder={copy.urlPlaceholder}
        />
        <button type="submit" className="jini-connectors-page__url-submit">{copy.connectAction}</button>
      </form>
      {urlError === undefined ? null : <p className="jini-connectors-page__error" role="alert">{urlError}</p>}

      {catalog.status === 'loading' ? <p className="jini-connectors-page__status">{copy.loadingState}</p> : null}
      {catalog.status === 'error' ? <p className="jini-connectors-page__error" role="alert">{copy.errorState}</p> : null}
      {catalog.status === 'ready' && catalog.listings.length === 0
        ? <p className="jini-connectors-page__empty">{copy.emptyState}</p>
        : null}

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
    </section>
  );
}
