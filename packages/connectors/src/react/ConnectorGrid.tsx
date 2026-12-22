/** @file The search results: one card per listing, with its state taken from the installer. */

import { ConnectorError } from '../core/errors.js';
import type { ConnectorListing } from '../ports/index.js';
import { resolveCard } from './card-resolution.js';
import type { ResolvedConnectorsCopy } from './copy.js';
import { failureText, type ConnectorErrorText } from './error-text.js';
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
          <Card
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
            actions={cardActions?.(listing, installer.installed.find((row) => row.id === card.installedId), {
              state: card.state,
              busy: card.state === 'connecting',
            })}
          />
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
  if (catalog.status === 'error') return <CatalogFailure error={catalog.error} copy={copy} errorText={context.errorText} onRetry={catalog.reload} />;
  if (listings.length === 0) return <p className="jini-connectors-page__empty">{copy.emptyState}</p>;
  return <ConnectorGrid context={context} listings={listings} showSource={showSource} />;
}
