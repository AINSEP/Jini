/** @file The search results: one card per listing, with its state taken from the installer. */

import { Fragment } from 'react';
import { ConnectorError } from '../core/errors.js';
import type { ConnectorListing } from '../ports/index.js';
import { resolveCard } from './card-resolution.js';
import type { ResolvedConnectorsCopy } from './copy.js';
import { failureText, type ConnectorErrorText } from './error-text.js';
import { failedOn, InstallerAlert } from './InstallerAlert.js';
import type { ConnectorsTabContext } from './tabs.js';

function CatalogFailure({ error, copy, errorText, onRetry }: {
  error: Error | undefined;
  copy: ResolvedConnectorsCopy;
  errorText: ConnectorErrorText | undefined;
  onRetry: () => void;
}) {
  return (
    <div className="jini-connectors-page__error" role="alert">
      <span>{copy.errorState}</span>{' '}
      {/* A typed failure carries text and a code a person can report; a raw exception may hold private detail. */}
      {error instanceof ConnectorError ? <><span>{failureText(error, errorText)}</span> <code>{error.code}</code>{' '}</> : null}
      <button type="button" onClick={onRetry}>{copy.retryAction}</button>
    </div>
  );
}

export function ConnectorGrid({ context, listings, showSource = false }: {
  context: ConnectorsTabContext;
  listings: readonly ConnectorListing[];
  showSource?: boolean;
}) {
  const { installer, copy, cardActions, components: { Card } } = context;
  return (
    <div className="jini-connectors-grid">
      {listings.map((listing) => {
        const card = resolveCard(listing, installer);
        return (
          <Fragment key={listing.id}>
          <Card
            listing={listing}
            showSource={showSource}
            copy={copy}
            state={card.state}
            installedId={card.installedId}
            authUrl={card.authUrl}
            reason={card.reason}
            code={card.code}
            onRetry={(id) => {
              void installer.check?.(id).catch(() => undefined);
            }}
            onConnect={(item) => {
              void installer.connect({ listing: item }).catch(() => undefined);
            }}
            onDisconnect={(id) => {
              void installer.disconnect(id).catch(() => undefined);
            }}
            actions={cardActions?.(listing, installer.installed.find((row) => row.id === card.installedId), {
              state: card.state,
              busy: card.state === 'connecting',
            })}
          />
          {failedOn(installer, listing.id, card.installedId)
            ? <InstallerAlert installer={installer} copy={copy} errorText={context.errorText} />
            : null}
          </Fragment>
        );
      })}
    </div>
  );
}

export function CatalogResults({ context, listings, showSource }: {
  context: ConnectorsTabContext;
  listings: readonly ConnectorListing[];
  showSource: boolean;
}) {
  const { catalog, copy } = context;
  if (catalog.status === 'loading') return <p className="jini-connectors-page__status">{copy.loadingState}</p>;
  if (catalog.status === 'error') {
    // Curated and folder entries do not depend on the catalog, so they stay beside its failure.
    const local = listings.filter((listing) => listing.source !== 'registry');
    return (
      <>
        <CatalogFailure error={catalog.error} copy={copy} errorText={context.errorText} onRetry={catalog.reload} />
        <ConnectorGrid context={context} listings={local} showSource={showSource} />
      </>
    );
  }
  if (listings.length === 0) return <p className="jini-connectors-page__empty">{copy.emptyState}</p>;
  return <ConnectorGrid context={context} listings={listings} showSource={showSource} />;
}
