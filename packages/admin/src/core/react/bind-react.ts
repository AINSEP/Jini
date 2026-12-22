import { Component, createContext, createElement, lazy, useContext, useState } from 'react';
import type { ComponentType, ReactNode, LazyExoticComponent, Context as ReactContext } from 'react';
import type { AdminInstance, AdminModule, ModulePageProps, ScopedPorts, TabViewProps } from '@jini-ai/core/contracts/admin-module';
import { AdminConfigError } from '@jini-ai/core/admin-runtime';
import { tryRecordFailureReference, type ActionFailureReporter } from '@jini-ai/core/errors/reporter';
import { isStaleChunkError, loadErrorText, reloadCurrentTab, staleChunkTitle, STALE_CHUNK_MESSAGE } from '@jini-ai/core/stale-chunk';
import { ADMIN_RECOVERY_OWNER } from './recovery-owner.js';
import { TabLoadFailure } from './tab-load-failure.js';

export { describeActionFailureCopy as describeAdminActionFailure } from '@jini-ai/core/errors/reporter';

/** The shell renders every module tab as a lazy component. */
export type LazyTabView = LazyExoticComponent<ComponentType<AdminTabViewProps>>;
export interface AdminTabViewProps extends TabViewProps {
  /** The tab signals while its import error state is visible, so its page can hide toolbar actions. */
  readonly onLoadFailureChange?: (failed: boolean) => void;
}
type Loader<P> = () => Promise<{ default: ComponentType<P> }>;
type Reporter = ActionFailureReporter;
export type ReactViews<M extends AdminModule> = {
  readonly [P in keyof M['pages']]: {
    readonly page: Loader<ModulePageProps<LazyTabView>>;
    readonly tabs: { readonly [T in keyof M['pages'][P]['tabs']]: Loader<TabViewProps> };
  };
};

interface RecoveryProps {
  children: ReactNode;
  title: string;
  onRetry?: (() => void) | undefined;
  recoverLoad?: (() => boolean) | undefined;
  appName?: string | undefined;
  incident: { step: string; operation: string; reporter?: Reporter | undefined };
}

interface RecoverySettings {
  boundary?: ComponentType<RecoveryProps> | undefined;
  reporter?: Reporter | undefined;
  appName?: string | undefined;
}

const RecoveryContext = createContext<RecoverySettings>({});

export function AdminRecoveryBrand({ appName, children }: { appName?: string | undefined; children: ReactNode }): ReactNode {
  const settings = useContext(RecoveryContext);
  return createElement(RecoveryContext.Provider, { value: { ...settings, appName: settings.appName ?? appName } }, children);
}

export function AdminRecoveryProvider({ boundary, reporter, appName, children }: RecoverySettings & { children: ReactNode }): ReactNode {
  // Branding can cross nested scopes while each recovery provider owns its boundary and reporter.
  const inheritedAppName = useContext(RecoveryContext).appName;
  return createElement(RecoveryContext.Provider, { value: { boundary, reporter, appName: appName ?? inheritedAppName } }, children);
}

export function useAdminRecoveryReporter(): Reporter | undefined {
  return useContext(RecoveryContext).reporter;
}

type RecoveryState = { failed: boolean; error: unknown; reference: string | undefined };

class DefaultRecoveryBoundary extends Component<RecoveryProps, RecoveryState> {
  override state: RecoveryState = { failed: false, error: undefined, reference: undefined };

  get [ADMIN_RECOVERY_OWNER](): boolean {
    return this.props.incident.reporter !== undefined;
  }

  static getDerivedStateFromError(error: unknown): RecoveryState {
    return { failed: true, error, reference: undefined };
  }

  override componentDidCatch(error: unknown): void {
    const { operation, step, reporter } = this.props.incident;
    const reference = tryRecordFailureReference({ operation, step, error }, { reporter });
    if (reference) this.setState({ reference });
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { recoverLoad, title } = this.props;
    const { error, reference } = this.state;
    // A view's own lazy import stays rejected after a local reset; only a new document can load it.
    if (isStaleChunkError(error)) {
      return createElement(StaleChunkOutlet, { detail: reference ? `Error reference: ${reference}` : loadErrorText(error) });
    }
    return createElement('div', { className: 'jini-kit-error', role: 'alert' },
      createElement('p', { className: 'jini-kit-error-text', role: 'heading', 'aria-level': 2 }, title),
      createElement(RecoveryDetails, { recoverLoad: recoverLoad?.(), reference, error }),
      createElement('button', { className: 'jini-kit-error-retry', type: 'button', onClick: this.retry }, 'Try again'),
    );
  }

  private retry = (): void => {
    this.props.onRetry?.();
    this.setState({ failed: false, error: undefined, reference: undefined });
  };
}

function RecoveryDetails({ recoverLoad, reference, error }: {
  recoverLoad: boolean | undefined; reference: string | undefined; error: unknown;
}): ReactNode {
  // A recorded reference replaces raw diagnostics, which may include private request data.
  const errorText = recoverLoad ? loadErrorText(error) : undefined;
  const detail = reference ? `Error reference: ${reference}` : errorText;
  return createElement('div', null,
    recoverLoad && createElement('p', null, 'Try again. If the problem continues, report the error below.'),
    detail && createElement('p', null, detail),
  );
}

/** Admin engines without a UI kit still contain faults. Composed hosts can supply KitErrorBoundary. */
export function AdminRecoveryBoundary({ incident, ...props }: RecoveryProps): ReactNode {
  const { boundary: Boundary = DefaultRecoveryBoundary, reporter, appName } = useContext(RecoveryContext);
  return createElement(Boundary, { appName, ...props, incident: { ...incident, reporter: incident.reporter ?? reporter } });
}

function StaleChunkOutlet({ detail }: { detail: string }): ReactNode {
  const { appName } = useContext(RecoveryContext);
  const branding = typeof document === 'undefined' ? undefined : document;
  return createElement('div', { className: 'jini-kit-error', role: 'alert' },
    createElement('p', { className: 'jini-kit-error-text' }, staleChunkTitle(appName, branding)),
    createElement('p', null, STALE_CHUNK_MESSAGE),
    createElement('p', null, detail),
    createElement('button', { className: 'jini-kit-error-retry', type: 'button', onClick: () => reloadCurrentTab(window) }, 'Reload'),
  );
}

interface LazyOutletOptions<P> {
  load: Loader<P>;
  title: string;
  step: string;
  reporter: Reporter | undefined;
  tabFailure?: ComponentType<LoadFailureProps<P>>;
}

export interface LoadFailureProps<P> {
  viewProps: P;
  retry: () => void;
  title: string;
  error: unknown;
  stale: boolean;
  incident: RecoveryProps['incident'];
}

function BoundTabLoadFailure(props: LoadFailureProps<AdminTabViewProps>): ReactNode {
  const { appName, reporter } = useContext(RecoveryContext);
  return createElement(TabLoadFailure, { ...props, appName, reporter: props.incident.reporter ?? reporter });
}

function createLazyView<P extends object>({ load, title, step, reporter, tabFailure }: LazyOutletOptions<P>) {
  type AttemptProps = { viewProps: P; retry: () => void };
  let loadFailed = false;
  const View = lazy<ComponentType<AttemptProps>>(async () => {
    try {
      const { default: Loaded } = await load();
      return { default: ({ viewProps }: AttemptProps) => createElement(Loaded, viewProps) };
    } catch (error) {
      // Handle stale imports at the loader so injected boundaries keep their existing render-error contract.
      const stale = isStaleChunkError(error);
      // Bound tabs own their import fallback, independently of the host's render-error boundary.
      if (tabFailure) {
        const incident = { step, reporter, operation: 'admin.outlet.render' };
        return { default: (props: AttemptProps) => createElement(tabFailure, { ...props, title, error, stale, incident }) };
      }
      // Ordinary page and standalone outlet failures retain their existing recovery boundary.
      if (stale) return { default: () => createElement(StaleChunkOutlet, { detail: loadErrorText(error) }) };
      // Only loader rejections may disclose import details. A mounted view can throw separately.
      loadFailed = true;
      throw error;
    }
  });
  return { View, didLoadFail: () => loadFailed };
}

export function lazyOutlet<P extends object>(options: LazyOutletOptions<P>): LazyExoticComponent<ComponentType<P>> {
  const { title, step, reporter } = options;
  let latest = createLazyView(options);
  function Outlet(props: P): ReactNode {
    const [{ view, attempt }, setView] = useState(() => ({ view: latest, attempt: 0 }));
    // React caches a failed lazy loader, so retry must create a fresh lazy component.
    const retry = (): void => {
      latest = createLazyView(options);
      setView({ view: latest, attempt: attempt + 1 });
    };
    return createElement(AdminRecoveryBoundary, {
      key: attempt, title, recoverLoad: view.didLoadFail, onRetry: retry, incident: { step, operation: 'admin.outlet.render', reporter },
      children: createElement(view.View, { viewProps: props, retry }),
    });
  }
  // Retain the public LazyExoticComponent shape while placing the boundary above the actual load.
  return lazy(async () => ({ default: Outlet }));
}

type BoundPages<M extends AdminModule> = {
  [P in keyof M['pages']]: {
    Page: LazyExoticComponent<ComponentType<ModulePageProps<LazyTabView>>>;
    tabs: { [T in keyof M['pages'][P]['tabs']]: LazyTabView };
  };
};
type ScopeProps = { admin: AdminInstance; children: ReactNode };
type ReactBinding<M extends AdminModule> = {
  module: M;
  pages: BoundPages<M>;
  Provider: (required: ScopeProps, optional?: Record<string, never>) => ReactNode;
  usePorts: (required?: Record<string, never>, optional?: Record<string, never>) => ScopedPorts<M>;
};

/** Every page and tab is lazy. The only port context is private to this binding;
 * a sibling module can never read another module's dependencies through a global locator. */
export function bindReact<const M extends AdminModule>(
  { module, views }: { module: M; views: ReactViews<M> },
  { context, reporter }: { context?: ReactContext<ScopedPorts<M> | null>; reporter?: Reporter } = {},
): ReactBinding<M> {
  const Context = context ?? createContext<ScopedPorts<M> | null>(null);
  function usePorts(
    _required: Record<string, never> = {},
    _optional: Record<string, never> = {},
  ): ScopedPorts<M> {
    const ports = useContext(Context);
    if (!ports) throw new AdminConfigError({ issues: [`React scope unavailable: ${module.id}`] });
    return ports;
  }
  function Provider({ admin, children }: ScopeProps, _optional: Record<string, never> = {}): ReactNode {
    return createElement(Context.Provider, { value: admin.scope({ module }) }, children);
  }
  return { module, pages: bindPages({ module, views, reporter }), Provider, usePorts };
}

function bindPages<M extends AdminModule>({ module, views, reporter }: {
  module: M; views: ReactViews<M>; reporter: Reporter | undefined;
}): BoundPages<M> {
  return Object.fromEntries(Object.entries(views).map(([id, raw]) => {
    const view = raw as { page: Loader<ModulePageProps<LazyTabView>>; tabs: Record<string, Loader<TabViewProps>> };
    const page = module.pages[id];
    return [id, {
      Page: lazyOutlet({ load: view.page, title: `The ${page?.label ?? id} page could not open.`, step: 'Open admin page', reporter }),
      tabs: Object.fromEntries(Object.entries(view.tabs).map(([tab, load]) => [tab, lazyOutlet<AdminTabViewProps>({
        load, title: `The ${page?.tabs[tab]?.label ?? tab} tab could not open.`, step: 'Open admin tab', reporter,
        tabFailure: BoundTabLoadFailure,
      })])),
    }];
  })) as BoundPages<M>;
}
