/** @file The connections already added, each with its status, sign-in, on/off and remove. */

import { useEffect, useRef, type ReactNode } from 'react';
import type { InstalledConnector } from '../ports/index.js';
import { resolveInstalled, type InstalledCard } from './card-resolution.js';
import type { ConnectorsTabContext } from './tabs.js';

function settle(action: Promise<unknown>): void {
  // The installer hook already records the failure for the alert.
  void action.catch(() => undefined);
}

function InstalledItem({ context, card, row }: { context: ConnectorsTabContext; card: InstalledCard; row: InstalledConnector }) {
  const { installer, copy, cardActions, components: { Card } } = context;
  const { setEnabled } = installer;
  return (
    <Card
      listing={card.listing}
      copy={copy}
      state={card.state}
      installedId={row.id}
      authUrl={card.authUrl}
      showTrust={card.known}
      onConnect={card.resumable ? (listing) => settle(installer.connect({ listing })) : undefined}
      onDisconnect={(id) => settle(installer.disconnect(id))}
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

export function InstalledList({ context }: { context: ConnectorsTabContext }) {
  const { installer, curated, catalog, copy, targetServerId } = context;
  if (installer.installed.length === 0) return <p className="jini-connectors-page__empty">{copy.noneAddedState}</p>;
  const listings = [...curated, ...catalog.listings];
  return (
    <ul className="jini-connectors-installed">
      {installer.installed.map((row) => (
        <InstalledEntry key={row.id} targeted={row.id === targetServerId}>
          <InstalledItem context={context} card={resolveInstalled(row, listings, installer)} row={row} />
        </InstalledEntry>
      ))}
    </ul>
  );
}
