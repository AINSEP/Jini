/** @file The connections already added, each with its status, sign-in, on/off and remove. */

import { useEffect, useRef, type ReactNode } from 'react';
import type { InstalledConnector } from '../ports/index.js';
import { resolveInstalled, type InstalledCard } from './card-resolution.js';
import { failedOn, InstallerAlert } from './InstallerAlert.js';
import type { ConnectorsTabContext } from './tabs.js';

function settle(action: Promise<unknown>): void {
  // The installer hook already records the failure for the alert.
  void action.catch(() => undefined);
}

function InstalledItem({ context, card, row }: { context: ConnectorsTabContext; card: InstalledCard; row: InstalledConnector }) {
  const { installer, copy, cardActions, components: { Card, Switch } } = context;
  const { setEnabled, check } = installer;
  return (
    <Card
      listing={card.listing}
      copy={copy}
      state={card.state}
      installedId={row.id}
      authUrl={card.authUrl}
      reason={card.reason}
      code={card.code}
      onRetry={check === undefined ? undefined : (id) => settle(check(id))}
      showTrust={card.known}
      onConnect={card.resumable ? (listing) => settle(installer.connect({ listing })) : undefined}
      onDisconnect={(id) => settle(installer.disconnect(id))}
      Switch={Switch}
      onToggle={setEnabled === undefined ? undefined : (id, enabled) => settle(setEnabled(id, enabled))}
      actions={cardActions?.(card.listing, row, { state: card.state, busy: card.state === 'connecting' })}
    />
  );
}

/** One row; the targeted one is highlighted and scrolled into view once it exists. */
function InstalledEntry({ targeted, children }: { targeted: boolean; children: ReactNode }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (targeted) ref.current?.scrollIntoView?.({ block: 'center' });
  }, [targeted]);
  return (
    <li ref={ref} className={targeted ? 'jini-connectors-installed__target' : undefined} aria-current={targeted ? 'true' : undefined}>
      {children}
    </li>
  );
}

export function InstalledList({ context, showFailures }: { context: ConnectorsTabContext; showFailures: boolean }) {
  const { installer, curated, catalog, copy, targetServerId, errorText } = context;
  const listings = [...curated, ...catalog.listings, ...(context.savedListings ?? [])];
  const cards = installer.installed.map((row) => ({ row, card: resolveInstalled(row, listings, installer) }));
  const failed = cards.find(({ row, card }) => failedOn(installer, row.id, card.listing.id))?.row.id;
  const alert = <InstallerAlert installer={installer} copy={copy} errorText={errorText} />;
  // A failure with no target is the list read itself: nothing is known about what has been added.
  const listUnread = installer.failure !== undefined && installer.failureTargetId === undefined;
  const noRows = listUnread ? null : <p className="jini-connectors-page__empty">{copy.noneAddedState}</p>;
  return (
    <>
      {/* A failure that belongs to no row here is shown above the list. */}
      {showFailures && failed === undefined ? alert : null}
      {cards.length === 0 ? noRows : (
        <ul className="jini-connectors-installed">
          {cards.map(({ row, card }) => (
            <InstalledEntry key={row.id} targeted={row.id === targetServerId}>
              <InstalledItem context={context} card={card} row={row} />
              {showFailures && failed === row.id ? alert : null}
            </InstalledEntry>
          ))}
        </ul>
      )}
    </>
  );
}
