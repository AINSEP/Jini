import { Component, createContext, createElement, lazy, useContext, useState } from 'react';
import type { ComponentType, ReactNode, LazyExoticComponent, Context as ReactContext } from 'react';
import type { AdminInstance, AdminModule, ModulePageProps, ScopedPorts, TabViewProps } from '@jini-ai/core/contracts/admin-module';
import { AdminConfigError } from '@jini-ai/core/admin-runtime';
import { tryRecordFailureReference, type ActionFailureReporter } from '@jini-ai/core/errors/reporter';
import { ADMIN_RECOVERY_OWNER } from './recovery-owner.js';

export { describeActionFailureCopy as describeAdminActionFailure } from '@jini-ai/core/errors/reporter';

/** The shell renders every module tab as a lazy component. */
export type LazyTabView = LazyExoticComponent<ComponentType<TabViewProps>>;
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
  incident: { step: string; operation: string; reporter?: Reporter | undefined };
}

const RecoveryContext = createContext<{ boundary?: ComponentType<RecoveryProps> | undefined; reporter?: Reporter | undefined }>({});

export function AdminRecoveryProvider({ boundary, reporter, children }: {
  boundary?: ComponentType<RecoveryProps> | undefined; reporter?: Reporter | undefined; children: ReactNode;
}): ReactNode {
  return createElement(RecoveryContext.Provider, { value: { boundary, reporter } }, children);
}

export function useAdminRecoveryReporter(): Reporter | undefined {
  return useContext(RecoveryContext).reporter;
}

class DefaultRecoveryBoundary extends Component<RecoveryProps, { failed: boolean; reference: string | undefined }> {
  override state = { failed: false, reference: undefined as string | undefined };

  get [ADMIN_RECOVERY_OWNER](): boolean {
    return this.props.incident.reporter !== undefined;
  }

  static getDerivedStateFromError(): { failed: boolean; reference: undefined } {
    return { failed: true, reference: undefined };
  }

  override componentDidCatch(error: unknown): void {
    const { operation, step, reporter } = this.props.incident;
    const reference = tryRecordFailureReference({ operation, step, error }, { reporter });
    if (reference) this.setState({ reference });
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return createElement('div', { role: 'alert' },
      createElement('h2', null, this.props.title),
      this.state.reference && createElement('p', null, `Error reference: ${this.state.reference}`),
      createElement('button', { type: 'button', onClick: this.retry }, 'Try again'),
    );
  }

  private retry = (): void => {
    this.props.onRetry?.();
    this.setState({ failed: false, reference: undefined });
  };
}

/** Admin engines without a UI kit still contain faults. Composed hosts can supply KitErrorBoundary. */
export function AdminRecoveryBoundary({ incident, ...props }: RecoveryProps): ReactNode {
  const { boundary: Boundary = DefaultRecoveryBoundary, reporter } = useContext(RecoveryContext);
  return createElement(Boundary, { ...props, incident: { ...incident, reporter: incident.reporter ?? reporter } });
}

function lazyOutlet<P extends object>(
  { load, title, step, reporter }: { load: Loader<P>; title: string; step: string; reporter: Reporter | undefined },
): LazyExoticComponent<ComponentType<P>> {
  let latest = lazy(load);
  function Outlet(props: P): ReactNode {
    const [{ View, attempt }, setView] = useState(() => ({ View: latest, attempt: 0 }));
    // React caches a failed lazy loader, so retry must create a fresh lazy component.
    const retry = (): void => {
      latest = lazy(load);
      setView({ View: latest, attempt: attempt + 1 });
    };
    return createElement(AdminRecoveryBoundary, {
      key: attempt, title, onRetry: retry, incident: { step, operation: 'admin.outlet.render', reporter },
      children: createElement(View as ComponentType<P>, props),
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
      tabs: Object.fromEntries(Object.entries(view.tabs).map(([tab, load]) => [tab, lazyOutlet({
        load, title: `The ${page?.tabs[tab]?.label ?? tab} tab could not open.`, step: 'Open admin tab', reporter,
      })])),
    }];
  })) as BoundPages<M>;
}
