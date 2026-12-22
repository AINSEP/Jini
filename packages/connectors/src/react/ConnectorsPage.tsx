/**
 * @file The connector page shell: header, tabs and the context each tab renders from.
 *
 * Ports and strings are props or context ports; this file owns only the wiring.
 * The default tab lists added connectors and offers one "Add connector" action.
 */

import { useId, useState, type ComponentType, type ReactNode } from 'react';
import type { SaveConnectorFiles } from '../catalog/connector-file.js';
import type {
  ConnectorCatalogPort,
  ConnectorInstaller,
  ConnectorListing,
  ConnectorsCopy,
  InstalledConnector,
} from '../ports/index.js';
import { ConnectorCard, type ConnectorCardProps } from './ConnectorCard.js';
import { useOptionalConnectorUiPorts } from './context.js';
import { resolveCopy, type ResolvedConnectorsCopy } from './copy.js';
import { defaultConnectorsTabs } from './default-tabs.js';
import { useConnectorCatalog, useConnectorInstaller } from './hooks.js';
import type { MarketplaceProps } from './Marketplace.js';
import { ConnectorTabBar, type ConnectorsTab, type ConnectorsTabContext } from './tabs.js';

export { connectorAuthCard, settledConnectorCard } from './card-resolution.js';

export interface ConnectorsPageProps {
  readonly catalog?: ConnectorCatalogPort | undefined;
  readonly installer?: ConnectorInstaller | undefined;
  readonly copy?: ConnectorsCopy | undefined;
  readonly marketplace?: MarketplaceProps;
  readonly saveConnectorFiles?: SaveConnectorFiles;
  /** Listings the host vouches for, usually from `curatedFromConfig`. */
  readonly curated?: readonly ConnectorListing[];
  /** Ordered tabs; defaults to `defaultConnectorsTabs`. The tab list is hidden when there is only one. */
  readonly tabs?: readonly ConnectorsTab[];
  /** Controls the selected tab, for hosts that route on it. */
  readonly activeTabId?: string | undefined;
  readonly onTabChange?: (id: string) => void;
  readonly components?: { readonly Card?: ComponentType<ConnectorCardProps> };
  readonly cardActions?: (listing: ConnectorListing, installed?: InstalledConnector) => ReactNode;
  readonly headerActions?: ReactNode;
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

function ConnectorsHeader({ copy, actions }: { copy: ConnectorsCopy; actions: ReactNode }) {
  return (
    <header className="jini-connectors-page__header">
      <h2 className="jini-connectors-page__title">{copy.pageTitle}</h2>
      <a className="jini-connectors-page__settings" href={copy.settingsLink}>{copy.settingsLabel}</a>
      {actions}
    </header>
  );
}

function ConnectorPanels({ context, tabs, activeTabId, onTabChange }: {
  context: ConnectorsTabContext;
  tabs: readonly ConnectorsTab[];
  activeTabId: string | undefined;
  onTabChange: ((id: string) => void) | undefined;
}) {
  const [selected, setSelected] = useState<string>();
  const panelId = useId();
  const wanted = activeTabId ?? selected;
  const active = tabs.find((tab) => tab.id === wanted) ?? tabs[0];
  if (active === undefined) return null;
  // One tab needs no tab list.
  if (tabs.length === 1) return <div className="jini-connectors-page__panel">{active.render(context)}</div>;
  const select = (id: string) => {
    setSelected(id);
    onTabChange?.(id);
  };
  return (
    <>
      <ConnectorTabBar tabs={tabs} activeId={active.id} panelId={panelId} copy={context.copy} onSelect={select} />
      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${active.id}`} className="jini-connectors-page__panel">
        {/* Keyed so one tab's state never carries into another. */}
        <div key={active.id}>{active.render(context)}</div>
      </div>
    </>
  );
}

function tabContext(
  props: ConnectorsPageProps,
  ports: Pick<ConnectorsTabContext, 'catalog' | 'installer'> & { copy: ResolvedConnectorsCopy },
): ConnectorsTabContext {
  return {
    ...ports,
    curated: props.curated ?? [],
    marketplace: props.marketplace,
    saveConnectorFiles: props.saveConnectorFiles,
    components: { Card: props.components?.Card ?? ConnectorCard },
    cardActions: props.cardActions,
  };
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
  const ports = usePortsHook();
  const copy = resolveCopy(requirePageCopy(props.copy ?? ports?.copy));
  const catalog = useCatalogHook({ catalog: props.catalog });
  const installer = useInstallerHook({ installer: props.installer });
  return (
    <section className="jini-connectors-page">
      <ConnectorsHeader copy={copy} actions={props.headerActions} />
      <ConnectorPanels
        context={tabContext(props, { catalog, installer, copy })}
        tabs={props.tabs ?? defaultConnectorsTabs}
        activeTabId={props.activeTabId}
        onTabChange={props.onTabChange}
      />
    </section>
  );
}
