/** @file The connections already added, each with its status, sign-in, on/off and remove. */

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
      actions={cardActions?.(card.listing, row)}
    />
  );
}

export function InstalledList({ context }: { context: ConnectorsTabContext }) {
  const { installer, curated, catalog, copy } = context;
  if (installer.installed.length === 0) return <p className="jini-connectors-page__empty">{copy.noneAddedState}</p>;
  const listings = [...curated, ...catalog.listings];
  return (
    <ul className="jini-connectors-installed">
      {installer.installed.map((row) => (
        <li key={row.id}>
          <InstalledItem context={context} card={resolveInstalled(row, listings, installer)} row={row} />
        </li>
      ))}
    </ul>
  );
}
