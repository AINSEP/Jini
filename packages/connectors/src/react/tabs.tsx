/** @file The page's tab contract and its accessible tab list. Hosts add, drop, reorder or replace tabs. */

import type { ComponentType, ReactNode } from 'react';
import type { SaveConnectorFiles } from '../catalog/connector-file.js';
import type { ConnectorError } from '../core/errors.js';
import type { ConnectorListing, InstalledConnector } from '../ports/index.js';
import type { ConnectorCardProps, ConnectorCardState } from './ConnectorCard.js';
import type { ResolvedConnectorsCopy } from './copy.js';
import type { ConnectorErrorText } from './error-text.js';
import type { UseConnectorCatalogResult, UseConnectorInstallerResult } from './hooks.js';
import type { ConnectorsKit } from './kit.js';
import type { MarketplaceProps } from './Marketplace.js';

/** Host actions for one card; `status` lets a button disable itself while a connect is running. */
export type ConnectorCardActions = (
  listing: ConnectorListing,
  installed: InstalledConnector | undefined,
  status: { readonly state: ConnectorCardState; readonly busy: boolean },
) => ReactNode;

/** Host content placed inside the built-in tabs. */
export interface ConnectorsSlots {
  /** Shown above the added connectors. */
  readonly beforeList?: ReactNode;
}

export interface ConnectorsTabContext {
  readonly catalog: UseConnectorCatalogResult;
  readonly installer: UseConnectorInstallerResult;
  readonly copy: ResolvedConnectorsCopy;
  readonly curated: readonly ConnectorListing[];
  /** Listings looked up for stored connections that the loaded catalog page does not describe. */
  readonly savedListings?: readonly ConnectorListing[] | undefined;
  /** Curated config rows that could not be read. */
  readonly curatedProblems?: readonly ConnectorError[] | undefined;
  readonly marketplace?: MarketplaceProps | undefined;
  readonly saveConnectorFiles?: SaveConnectorFiles | undefined;
  readonly components: ConnectorsKit & { readonly Card: ComponentType<ConnectorCardProps> };
  readonly cardActions?: ConnectorCardActions | undefined;
  readonly scopeId?: string | undefined;
  /** The stored connection to highlight and scroll to. */
  readonly targetServerId?: string | undefined;
  readonly errorText?: ConnectorErrorText | undefined;
  readonly slots?: ConnectorsSlots | undefined;
}

export interface ConnectorsTab {
  readonly id: string;
  readonly label: string | ((copy: ResolvedConnectorsCopy) => string);
  readonly icon?: ReactNode;
  readonly render: (context: ConnectorsTabContext) => ReactNode;
}

function destination(key: string, index: number, count: number): number | undefined {
  const destinations: Record<string, number> = {
    ArrowLeft: (index - 1 + count) % count,
    ArrowRight: (index + 1) % count,
    Home: 0,
    End: count - 1,
  };
  return destinations[key];
}

export function ConnectorTabBar({ tabs, activeId, panelId, copy, onSelect }: {
  tabs: readonly ConnectorsTab[];
  activeId: string;
  panelId: string;
  copy: ResolvedConnectorsCopy;
  onSelect: (id: string) => void;
}) {
  return (
    <div role="tablist" aria-label={copy.viewsLabel} className="jini-connectors-tabs">
      {tabs.map(({ id, label, icon }, index) => (
        <button
          key={id}
          id={`${panelId}-${id}`}
          type="button"
          role="tab"
          className="jini-connectors-tabs__tab"
          aria-selected={id === activeId}
          tabIndex={id === activeId ? 0 : -1}
          aria-controls={panelId}
          onClick={() => onSelect(id)}
          onKeyDown={(event) => {
            const target = tabs[destination(event.key, index, tabs.length) ?? -1];
            // Only tab navigation keys should move focus and activate a different panel.
            if (target === undefined) return;
            event.preventDefault();
            onSelect(target.id);
            event.currentTarget.ownerDocument.getElementById(`${panelId}-${target.id}`)?.focus();
          }}
        >
          {icon === undefined ? null : <span aria-hidden="true">{icon}</span>}
          {typeof label === 'function' ? label(copy) : label}
        </button>
      ))}
    </div>
  );
}
