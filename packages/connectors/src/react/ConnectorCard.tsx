/**
 * @file One connector card: title, publisher, trust badge, description and the
 * state-dependent action. Copy is entirely host-supplied; the card never
 * invents a label.
 */

import { Switch } from '@jini-ai/ui-kit/react';
import { useState, type ReactNode } from 'react';
import { assertConnectorHttpsUrl } from '../core/url.js';
import type { ConnectorListing, ConnectorsCopy } from '../ports/index.js';
import { resolveCopy, sourceLabel, type ResolvedConnectorsCopy } from './copy.js';

export type ConnectorCardState = 'idle' | 'connecting' | 'connected' | 'needs_auth' | 'disabled' | 'offline' | 'error' | 'checking';

export interface ConnectorCardProps {
  readonly listing: ConnectorListing;
  readonly copy: ConnectorsCopy;
  readonly showSource?: boolean;
  readonly state?: ConnectorCardState;
  /** The stored connection id for a connected listing, used by the disconnect action. */
  readonly installedId?: string | undefined;
  /** Why an `offline` or `error` connection is not usable, and the code to report. */
  readonly reason?: string | undefined;
  readonly code?: string | undefined;
  /** Tests an `offline` or `error` connection again. */
  readonly onRetry?: ((installedId: string) => void) | undefined;
  /** Where a `needs_auth` card sends the person, when the host knows it. */
  readonly authUrl?: string | undefined;
  readonly onConnect?: ((listing: ConnectorListing) => void) | undefined;
  readonly onDisconnect?: ((installedId: string) => void) | undefined;
  /** Whether to badge the publisher; off for a stored connection with no catalog entry. */
  readonly showTrust?: boolean | undefined;
  /** Turns the stored connection on or off; the switch appears only with `installedId`. */
  readonly onToggle?: ((installedId: string, enabled: boolean) => void) | undefined;
  /** Host-supplied actions, rendered after the built-in ones. */
  readonly actions?: ReactNode;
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

function removeAction({ copy, installedId, onDisconnect }: Pick<ConnectorCardProps, 'copy' | 'installedId' | 'onDisconnect'>): ReactNode {
  if (installedId === undefined) return null;
  return (
    <button type="button" className="jini-connectors-card__action" onClick={() => onDisconnect?.(installedId)}>
      {copy.disconnectAction}
    </button>
  );
}

function statusText({ copy, state, reason, code }: {
  copy: ResolvedConnectorsCopy;
  state: 'offline' | 'error' | 'checking';
  reason: string | undefined;
  code: string | undefined;
}): string {
  if (state === 'checking') return copy.checkingStatus;
  const label = state === 'offline' ? copy.offlineStatus : copy.errorStatus;
  const why = reason === undefined ? label : `${label}: ${reason}`;
  return code === undefined ? why : `${why} (${code})`;
}

function retryButton({ copy, state, installedId, onRetry }: {
  copy: ResolvedConnectorsCopy;
  state: ConnectorCardState;
  installedId: string | undefined;
  onRetry: ConnectorCardProps['onRetry'];
}): ReactNode {
  if (state === 'checking' || installedId === undefined || onRetry === undefined) return null;
  return (
    <button type="button" className="jini-connectors-card__action" onClick={() => onRetry(installedId)}>
      {copy.retryAction}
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
  reason,
  code,
  onRetry,
}: Required<Pick<ConnectorCardProps, 'listing' | 'state'>> & { copy: ResolvedConnectorsCopy } & Pick<ConnectorCardProps, 'installedId' | 'authUrl' | 'onConnect' | 'onDisconnect' | 'reason' | 'code' | 'onRetry'>): ReactNode {
  if (state === 'offline' || state === 'error' || state === 'checking') {
    return (
      <>
        <span className="jini-connectors-card__status" role="status">{statusText({ copy, state, reason, code })}</span>
        {retryButton({ copy, state, installedId, onRetry })}
        {removeAction({ copy, installedId, onDisconnect })}
      </>
    );
  }
  if (state === 'connecting') {
    return <button type="button" className="jini-connectors-card__action" disabled>{copy.connectingAction}</button>;
  }
  if (state === 'connected' || state === 'disabled') {
    return (
      <>
        {state === 'disabled'
          ? <a className="jini-connectors-card__status" href={copy.settingsLink}>{copy.settingsLabel}</a>
          : <span className="jini-connectors-card__status">{copy.connectedStatus}</span>}
        {removeAction({ copy, installedId, onDisconnect })}
      </>
    );
  }
  if (state === 'needs_auth') {
    return (
      <>
        {authUrl === undefined ? resumeSignIn({ listing, copy, onConnect }) : (
          <a className="jini-connectors-card__action" href={authUrl} target="_blank" rel="noreferrer noopener">
            {copy.needsAuthStatus}
          </a>
        )}
        {/* A stored connection stays removable even when its sign-in never finishes. */}
        {removeAction({ copy, installedId, onDisconnect })}
      </>
    );
  }
  return (
    <button type="button" className="jini-connectors-card__action" onClick={() => onConnect?.(listing)}>
      {copy.connectAction}
    </button>
  );
}

function cardImageUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    // Hosts can supply listings directly, bypassing the registry parser.
    return assertConnectorHttpsUrl({ url }).href;
  } catch {
    return undefined;
  }
}

function CardIcon({ src }: { src: string | undefined }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="jini-connectors-card__icon" aria-hidden="true">
      {src && !failed ? (
        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" crossOrigin="anonymous" onError={() => setFailed(true)} />
      ) : (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
          <path d="M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v3" />
        </svg>
      )}
    </span>
  );
}

function TrustBadge({ listing, copy }: { listing: ConnectorListing; copy: ConnectorsCopy }) {
  return (
    <span
      className={`jini-connectors-badge jini-connectors-badge--${listing.verifiedPublisher ? 'verified' : 'community'}`}
      data-verified={listing.verifiedPublisher ? 'true' : 'false'}
    >
      {listing.verifiedPublisher ? copy.verifiedBadge : copy.communityBadge}
    </span>
  );
}

function EnabledSwitch({ listing, copy, state, installedId, onToggle }: {
  listing: ConnectorListing;
  copy: ResolvedConnectorsCopy;
  state: ConnectorCardState;
  installedId: string | undefined;
  onToggle: ConnectorCardProps['onToggle'];
}) {
  // There is nothing to switch until a connection is stored.
  if (onToggle === undefined || installedId === undefined) return null;
  return (
    <Switch
      label={copy.enabledLabel}
      attrs={{ 'aria-label': `${copy.enabledLabel}: ${listing.title}` }}
      checked={state !== 'disabled'}
      disabled={state === 'connecting'}
      onCheckedChange={({ checked }) => onToggle(installedId, checked)}
    />
  );
}

export function ConnectorCard({
  listing,
  copy,
  state = 'idle',
  showSource = false,
  showTrust = true,
  installedId,
  authUrl,
  onConnect,
  onDisconnect,
  onToggle,
  actions,
  reason,
  code,
  onRetry,
}: ConnectorCardProps) {
  const labels = resolveCopy(copy);
  const icon = cardImageUrl(listing.iconUrl);
  const publisher = listing.publisherName?.trim();
  return (
    <article className="jini-connectors-card" data-connector-id={listing.id} data-state={state}>
      <header className="jini-connectors-card__header">
        <CardIcon key={icon} src={icon} />
        <h3 className="jini-connectors-card__title">{listing.title}</h3>
        <div className="jini-connectors-card__meta">
          {publisher && publisher !== listing.publisher ? <span className="jini-connectors-card__publisher">{publisher}</span> : null}
          {showTrust ? <TrustBadge listing={listing} copy={copy} /> : null}
          {showSource ? <span className="jini-connectors-card__source">{sourceLabel(listing.source, labels)}</span> : null}
        </div>
      </header>
      {listing.description === '' ? null : (
        <p className="jini-connectors-card__description">{listing.description}</p>
      )}
      <footer className="jini-connectors-card__actions">
        <EnabledSwitch listing={listing} copy={labels} state={state} installedId={installedId} onToggle={onToggle} />
        {cardActions({ listing, copy: labels, state, installedId, authUrl, onConnect, onDisconnect, reason, code, onRetry })}
        {actions}
      </footer>
    </article>
  );
}
