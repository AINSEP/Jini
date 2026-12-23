/**
 * @file The connector browser: search, trust filter, paste-a-URL, and a grid of
 * cards whose state follows the installer, in host-extendable tabs.
 *
 * Ports and strings are props or context ports; this file owns only the wiring
 * between the hooks and the cards. The sections are separate small components
 * so no one function carries the whole screen. The default tab lists added connectors and offers one "Add connector" action.
 */

import { useId, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import type { SaveConnectorFiles } from '../catalog/connector-file.js';
import type { ConnectorError } from '../core/errors.js';
import type {
  ConnectorCatalogPort,
  ConnectorInstaller,
  ConnectorListing,
  ConnectorsCopy,
} from '../ports/index.js';
import { ConnectorCard, type ConnectorCardProps } from './ConnectorCard.js';
import { useOptionalConnectorUiPorts, type ConnectorUiPorts } from './context.js';
import { resolveCopy, type ResolvedConnectorsCopy } from './copy.js';
import { defaultConnectorsTabs } from './default-tabs.js';
import type { ConnectorErrorText } from './error-text.js';
import { useConnectorCatalog, useConnectorInstaller } from './hooks.js';
import type { ConnectorsKit } from './kit.js';
import type { MarketplaceProps } from './Marketplace.js';
import { useSavedListings } from './saved-listings.js';
import { withScope } from './scope.js';
import { useSignInNotice } from './sign-in.js';
import { ConnectorTabBar, type ConnectorCardActions, type ConnectorsSlots, type ConnectorsTab, type ConnectorsTabContext } from './tabs.js';

export { connectorAuthCard, settledConnectorCard } from './card-resolution.js';

export interface ConnectorsPageProps {
  readonly catalog?: ConnectorCatalogPort | undefined;
  readonly installer?: ConnectorInstaller | undefined;
  readonly copy?: ConnectorsCopy | undefined;
  /** The host's dialog and switch; required here or in the provider's ports. */
  readonly kit?: ConnectorsKit | undefined;
  readonly marketplace?: MarketplaceProps;
  readonly saveConnectorFiles?: SaveConnectorFiles;
  /** Listings the host vouches for, usually from `curatedFromConfig`. */
  readonly curated?: readonly ConnectorListing[];
  /** Ordered tabs; defaults to `defaultConnectorsTabs`. The tab list is hidden when there is only one. */
  readonly tabs?: readonly ConnectorsTab[];
  /** Controls the selected tab, for hosts that route on it. The first tab is the default and catches unknown ids. */
  readonly tabId?: string | undefined;
  readonly onTabChange?: (id: string) => void;
  readonly components?: { readonly Card?: ComponentType<ConnectorCardProps> };
  readonly cardActions?: ConnectorCardActions;
  readonly headerActions?: ReactNode;
  /** Set false when the host already shows a heading. Defaults to true. */
  readonly showTitle?: boolean;
  /** Set false to drop the settings link. Defaults to true. */
  readonly showSettingsLink?: boolean;
  /** Curated config rows that could not be read, from `readCuratedConfig`; shown in the add dialog. */
  readonly curatedProblems?: readonly ConnectorError[];
  /** `panel` drops the header (and `headerActions`) for a host that has its own frame. Defaults to `page`. */
  readonly chrome?: 'page' | 'panel';
  /** The stored connection to highlight and scroll to. */
  readonly targetServerId?: string | undefined;
  /** App or area the installer calls are for; see `ConnectorScope`. */
  readonly scopeId?: string | undefined;
  /** The host's wording for a failure code. */
  readonly errorText?: ConnectorErrorText;
  readonly slots?: ConnectorsSlots;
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
  readonly useSignInHook?: typeof useSignInNotice;
  readonly useSavedListingsHook?: typeof useSavedListings;
}

interface HeaderParts {
  readonly copy: ConnectorsCopy;
  readonly actions: ReactNode;
  readonly showTitle: boolean;
  readonly showSettingsLink: boolean;
}

function ConnectorsHeader({ copy, actions, showTitle, showSettingsLink }: HeaderParts) {
  if (!showTitle && !showSettingsLink && !actions) return null;
  return (
    <header className="jini-connectors-page__header">
      {showTitle ? <h2 className="jini-connectors-page__title">{copy.pageTitle}</h2> : null}
      {showSettingsLink ? <a className="jini-connectors-page__settings" href={copy.settingsLink}>{copy.settingsLabel}</a> : null}
      {actions}
    </header>
  );
}

function ConnectorPanels({ context, tabs, tabId, onTabChange }: {
  context: ConnectorsTabContext;
  tabs: readonly ConnectorsTab[];
  tabId: string | undefined;
  onTabChange: ((id: string) => void) | undefined;
}) {
  const [selected, setSelected] = useState<string>();
  const panelId = useId();
  const wanted = tabId ?? selected;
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
  { kit, ...ports }: Pick<ConnectorsTabContext, 'catalog' | 'installer' | 'savedListings'> & { copy: ResolvedConnectorsCopy; kit: ConnectorsKit },
): ConnectorsTabContext {
  return {
    ...ports,
    curated: props.curated ?? [],
    curatedProblems: props.curatedProblems,
    marketplace: props.marketplace,
    saveConnectorFiles: props.saveConnectorFiles,
    components: { ...kit, Card: props.components?.Card ?? ConnectorCard },
    cardActions: props.cardActions,
    scopeId: props.scopeId,
    targetServerId: props.targetServerId,
    errorText: props.errorText,
    slots: props.slots,
  };
}

function requirePageCopy(copy: ConnectorsCopy | undefined): ConnectorsCopy {
  // Standalone consumers must supply the same required copy as provider consumers.
  if (copy === undefined) throw new Error('ConnectorsPage: pass copy or render inside ConnectorUiProvider.');
  return copy;
}

function requirePageKit(kit: ConnectorsKit | undefined): ConnectorsKit {
  if (kit === undefined) throw new Error('ConnectorsPage: pass kit ({ Dialog, Switch }) or give it to ConnectorUiProvider.');
  return kit;
}

/** Stands in when search comes only from curated entries or a registry client. */
const noCatalog: ConnectorCatalogPort = {
  list: async () => ({ listings: [], nextCursor: null, dropped: 0, stale: false }),
  find: async () => undefined,
};

function catalogPort(props: ConnectorsPageProps, provided: ConnectorCatalogPort | undefined): ConnectorCatalogPort | undefined {
  const searchable = props.curated !== undefined || props.marketplace !== undefined;
  return props.catalog ?? provided ?? (searchable ? noCatalog : undefined);
}

/** The page's own ports, each falling back to the provider's. */
function pagePorts(props: ConnectorsPageProps, provided: ConnectorUiPorts | null) {
  return {
    copy: resolveCopy(requirePageCopy(props.copy ?? provided?.copy)),
    kit: requirePageKit(props.kit ?? provided?.kit),
    catalog: catalogPort(props, provided?.catalog),
    installer: props.installer ?? provided?.installer,
  };
}

function PageFrame({ chrome, header, children }: { chrome: 'page' | 'panel'; header: HeaderParts; children: ReactNode }) {
  if (chrome === 'panel') return <div className="jini-connectors-page jini-connectors-page--panel">{children}</div>;
  return (
    <section className="jini-connectors-page">
      <ConnectorsHeader {...header} />
      {children}
    </section>
  );
}

function headerParts(props: ConnectorsPageProps, copy: ConnectorsCopy): HeaderParts {
  return {
    copy,
    actions: props.headerActions,
    showTitle: props.showTitle ?? true,
    showSettingsLink: props.showSettingsLink ?? true,
  };
}

function SignInNotice({ titles, copy }: { titles: readonly string[]; copy: ResolvedConnectorsCopy }) {
  if (titles.length === 0) return null;
  return <p role="status" className="jini-connectors-page__signed-in">{copy.signedInStatus}: {titles.join(', ')}</p>;
}

/**
 * @throws {Error} When `copy` or `kit` is neither passed nor provided by context.
 * @complexity O(listings × installed) per render.
 */
export function ConnectorsPage({
  useCatalogHook = useConnectorCatalog,
  useInstallerHook = useConnectorInstaller,
  usePortsHook = useOptionalConnectorUiPorts,
  useSignInHook = useSignInNotice,
  useSavedListingsHook = useSavedListings,
  ...props
}: ConnectorsPageProps & ConnectorsPageHookInjection = {}) {
  const { copy, kit, catalog: catalogSource, installer: port } = pagePorts(props, usePortsHook());
  const catalog = useCatalogHook({ catalog: catalogSource });
  const scoped = useMemo(() => port && withScope(port, props.scopeId), [port, props.scopeId]);
  const installer = useInstallerHook({ installer: scoped });
  const signedIn = useSignInHook(installer);
  const savedListings = useSavedListingsHook({ port: catalogSource, page: catalog, curated: props.curated, installer });
  return (
    <PageFrame chrome={props.chrome ?? 'page'} header={headerParts(props, copy)}>
      <SignInNotice titles={signedIn} copy={copy} />
      <ConnectorPanels
        context={tabContext(props, { catalog, installer, copy, kit, savedListings })}
        tabs={props.tabs ?? defaultConnectorsTabs}
        tabId={props.tabId}
        onTabChange={props.onTabChange}
      />
    </PageFrame>
  );
}
