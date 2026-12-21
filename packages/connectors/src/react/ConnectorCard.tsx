/**
 * @file One connector card: title, publisher, trust badge, description and the
 * state-dependent action. Copy is entirely host-supplied; the card never
 * invents a label.
 */

import type { ReactNode } from 'react';
import type { ConnectorListing, ConnectorsCopy } from '../ports/index.js';

export type ConnectorCardState = 'idle' | 'connecting' | 'connected' | 'needs_auth' | 'disabled';

export interface ConnectorCardProps {
  readonly listing: ConnectorListing;
  readonly copy: ConnectorsCopy;
  readonly showSource?: boolean;
  readonly state?: ConnectorCardState;
  /** The stored connection id for a connected listing, used by the disconnect action. */
  readonly installedId?: string | undefined;
  /** Where a `needs_auth` card sends the person, when the host knows it. */
  readonly authUrl?: string | undefined;
  readonly onConnect?: ((listing: ConnectorListing) => void) | undefined;
  readonly onDisconnect?: ((installedId: string) => void) | undefined;
}

function resumeSignIn({ listing, copy, onConnect }: Pick<ConnectorCardProps, 'listing' | 'copy' | 'onConnect'>): ReactNode {
  // A standalone display-only card may not have an installer.
  if (onConnect === undefined) return <span className="jini-connectors-card__status">{copy.needsAuthStatus}</span>;
  return (
    <button type="button" className="jini-connectors-card__action" onClick={() => onConnect(listing)}>
      {copy.needsAuthStatus}
    </button>
  );
}

function cardActions({
  listing,
  copy,
  state,
  installedId,
  authUrl,
  onConnect,
  onDisconnect,
}: Required<Pick<ConnectorCardProps, 'listing' | 'copy' | 'state'>> & Pick<ConnectorCardProps, 'installedId' | 'authUrl' | 'onConnect' | 'onDisconnect'>): ReactNode {
  if (state === 'connecting') {
    return <button type="button" className="jini-connectors-card__action" disabled>{copy.connectingAction}</button>;
  }
  if (state === 'connected' || state === 'disabled') {
    return (
      <>
        {state === 'disabled'
          ? <a className="jini-connectors-card__status" href={copy.settingsLink}>{copy.settingsLabel}</a>
          : <span className="jini-connectors-card__status">{copy.connectedStatus}</span>}
        {installedId === undefined ? null : (
          <button type="button" className="jini-connectors-card__action" onClick={() => onDisconnect?.(installedId)}>
            {copy.disconnectAction}
          </button>
        )}
      </>
    );
  }
  if (state === 'needs_auth') {
    return authUrl === undefined ? resumeSignIn({ listing, copy, onConnect }) : (
      <a className="jini-connectors-card__action" href={authUrl} target="_blank" rel="noreferrer noopener">
        {copy.needsAuthStatus}
      </a>
    );
  }
  return (
    <button type="button" className="jini-connectors-card__action" onClick={() => onConnect?.(listing)}>
      {copy.connectAction}
    </button>
  );
}

const sourceLabel: Record<ConnectorListing['source'], string> = {
  curated: 'Curated',
  folder: 'Your folder',
  registry: 'Registry',
  url: 'Pasted URL',
};

export function ConnectorCard({
  listing,
  copy,
  state = 'idle',
  showSource = false,
  installedId,
  authUrl,
  onConnect,
  onDisconnect,
}: ConnectorCardProps) {
  return (
    <article className="jini-connectors-card" data-connector-id={listing.id} data-state={state}>
      <header className="jini-connectors-card__header">
        <h3 className="jini-connectors-card__title">{listing.title}</h3>
        <span className="jini-connectors-card__publisher">{listing.publisher}</span>
        <span
          className={`jini-connectors-badge jini-connectors-badge--${listing.verifiedPublisher ? 'verified' : 'community'}`}
          data-verified={listing.verifiedPublisher ? 'true' : 'false'}
        >
          {listing.verifiedPublisher ? copy.verifiedBadge : copy.communityBadge}
        </span>
        {showSource ? <span className="jini-connectors-card__source">{sourceLabel[listing.source]}</span> : null}
      </header>
      {listing.description === '' ? null : (
        <p className="jini-connectors-card__description">{listing.description}</p>
      )}
      <footer className="jini-connectors-card__actions">
        {cardActions({ listing, copy, state, installedId, authUrl, onConnect, onDisconnect })}
      </footer>
    </article>
  );
}
