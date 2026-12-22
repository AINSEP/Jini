// KitErrorBoundary — contains render-time exceptions in a subtree so a bad
// input (a malformed config file, a deleted asset) never takes down the
// whole app with a white screen; instead the boundary catches the throw and
// shows a recoverable "reload view" fallback.
//
// React error boundaries must be class components (no hooks), so the generic
// catch lives in `ErrorBoundary` and the translated fallback is supplied by
// the functional `KitErrorBoundary` wrapper.
import { Component, createContext, useContext, type ReactElement, type ReactNode } from 'react';
import { isStaleChunkError, loadErrorText, reloadCurrentTab, staleChunkTitle, STALE_CHUNK_MESSAGE } from '@jini-ai/core/stale-chunk';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { tryRecordFailureReference, type ActionFailureReporter } from '@jini-ai/core/errors/reporter';

export { describeActionFailureCopy as uiActionFailure, tryRecordFailureReference as recordUiIncident } from '@jini-ai/core/errors/reporter';

type UiReporter = ActionFailureReporter;
type UiIncident = { step: string; operation: string; reporter?: UiReporter | undefined };
const UiReporterContext = createContext<UiReporter | undefined>(undefined);

export function UiFailureProvider({ reporter, children }: { reporter: UiReporter; children: ReactNode }): ReactElement {
  return <UiReporterContext.Provider value={reporter}>{children}</UiReporterContext.Provider>;
}

export function useUiFailureReporter(): UiReporter | undefined {
  return useContext(UiReporterContext);
}

type LoadRecovery = boolean | (() => boolean);

function shouldRecoverLoad(recoverLoad: LoadRecovery): boolean {
  return typeof recoverLoad === 'function' ? recoverLoad() : recoverLoad;
}

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback: (retry: () => void, reference: string | undefined, error: unknown) => ReactNode;
  recoverLoad: LoadRecovery;
  onError?: ((error: unknown) => void) | undefined;
  incident?: UiIncident | undefined;
  resetKey?: unknown;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: unknown;
  reference: string | undefined;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false, error: undefined, reference: undefined };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { hasError: true, error, reference: undefined };
  }

  override componentDidCatch(error: unknown): void {
    const { incident, onError, recoverLoad } = this.props;
    // A replaced build is expected, so a loader boundary offers a reload without recording an incident.
    if (shouldRecoverLoad(recoverLoad) && isStaleChunkError(error)) return;
    const reference = incident && tryRecordFailureReference({ ...incident, error }, { reporter: incident.reporter });
    if (reference) this.setState({ reference });
    orFallbackSync({ work: () => onError?.(error), step: 'Notify UI render observer', fallback: undefined });
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps, prevState: ErrorBoundaryState): void {
    // `prevState` keeps a signal that arrived in the same update as the fault from clearing it.
    if (prevState.hasError && this.state.hasError && !Object.is(prevProps.resetKey, this.props.resetKey)) this.retry();
  }

  private retry = (): void => this.setState({ hasError: false, error: undefined, reference: undefined });

  override render(): ReactNode {
    if (this.state.hasError) return this.props.fallback(this.retry, this.state.reference, this.state.error);
    return this.props.children;
  }
}

/** React invokes the root's caught callback even when the nearest boundary records the incident. */
export function ownsKitRenderFailure({ errorBoundary }: { errorBoundary?: unknown }): boolean {
  return errorBoundary instanceof ErrorBoundary && errorBoundary.props.incident?.reporter !== undefined;
}

type RecoveryFallback = (incidentRef: string | undefined, reset: () => void) => ReactNode;

export type KitErrorBoundaryProps = {
  children: ReactNode;
  /**
   * Called with the caught error, e.g. to forward it to an analytics sink.
   * Defaults to a no-op — the boundary still recovers locally either way.
   * The callback is now optional without an explicit default, and observer failures are contained.
   */
  onError?: (error: unknown) => void;
  retryLabel?: string;
  recoverLoad?: LoadRecovery | undefined;
  appName?: string | undefined;
  /** Host-owned recovery UI, called again if an incident reference becomes available. */
  fallback?: RecoveryFallback | undefined;
  /**
   * Use when the owner needs to recreate resources or reload the page.
   * Called before the boundary clears its error. Lazy owners must create a new lazy component
   * here because React caches a rejected import on the old component.
   */
  onRetry?: (() => void) | undefined;
  /**
   * Reset signal, such as the current route. Changing it clears a boundary that has failed;
   * healthy children are not remounted. `onRetry` is not called for it.
   */
  resetKey?: unknown;
  useUiFailureReporterHook?: typeof useUiFailureReporter;
} & ({ incident?: undefined; title?: string } | {
  /** Uses the host reporter or the nearest UI failure provider. */
  incident: UiIncident;
  title: string;
});

export function KitErrorBoundary({
  children,
  onError,
  incident,
  title = 'Something went wrong loading this view.',
  recoverLoad = false,
  appName,
  retryLabel = 'Try again',
  fallback,
  onRetry,
  resetKey,
  useUiFailureReporterHook = useUiFailureReporter,
}: KitErrorBoundaryProps): ReactElement {
  const reporter = useUiFailureReporterHook();
  return (
    <ErrorBoundary
      onError={onError}
      incident={incident && { ...incident, reporter: incident.reporter ?? reporter }}
      recoverLoad={recoverLoad}
      resetKey={resetKey}
      fallback={(retry, reference, error) => {
        const reset = () => { onRetry?.(); retry(); };
        const loadFailed = shouldRecoverLoad(recoverLoad);
        // Chunk failures need a fresh document even if the host supplied a local reset fallback.
        // React.lazy keeps a rejected import, so a local reset can never load a missing chunk.
        //
        // Only boundaries around lazy loaders may replace a local reset with a document reload.
        // Elsewhere the host's own fallback stays.
        if (isStaleChunkError(error) && (loadFailed || !fallback)) {
          return <RecoveryNotice title={staleChunkTitle(appName, typeof document === 'undefined' ? undefined : document)} retryLabel="Reload" retry={() => reloadCurrentTab(window)}>
            <p>{STALE_CHUNK_MESSAGE}</p>
            <p>{reference ? `Error reference: ${reference}` : loadErrorText(error)}</p>
          </RecoveryNotice>;
        }
        // A host fallback may intentionally return null for a failed optional subtree.
        if (fallback) return fallback(reference, reset);
        return <RecoveryNotice title={title} retryLabel={retryLabel} retry={reset}>
          <RecoveryDetails recoverLoad={loadFailed} reference={reference} error={error} />
        </RecoveryNotice>;
      }}
    >
      {children}
    </ErrorBoundary>
  );
}

function RecoveryNotice({ title, retryLabel, retry, children }: {
  title: string; retryLabel: string; retry: () => void; children: ReactNode;
}): ReactElement {
  return (
    <div className="jini-kit-error" role="alert" data-testid="kit-error-boundary" data-kit-render-recovery="">
      <p className="jini-kit-error-text">{title}</p>
      {children}
      <button type="button" className="jini-kit-error-retry" onClick={retry}>{retryLabel}</button>
    </div>
  );
}

function RecoveryDetails({ recoverLoad, reference, error }: {
  recoverLoad: boolean; reference: string | undefined; error: unknown;
}): ReactNode {
  return <>
    {recoverLoad && <p>Try again. If the problem continues, report the error below.</p>}
    {/* The reference lets a reporter look up diagnostics without exposing private input. */}
    {reference ? <p>Error reference: {reference}</p> : recoverLoad && <p>{loadErrorText(error)}</p>}
  </>;
}
