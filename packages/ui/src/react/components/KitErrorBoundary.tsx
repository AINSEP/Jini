// KitErrorBoundary — contains render-time exceptions in a subtree so a bad
// input (a malformed config file, a deleted asset) never takes down the
// whole app with a white screen; instead the boundary catches the throw and
// shows a recoverable "reload view" fallback.
//
// React error boundaries must be class components (no hooks), so the generic
// catch lives in `ErrorBoundary` and the translated fallback is supplied by
// the functional `KitErrorBoundary` wrapper.
import { Component, createContext, useContext, type ReactElement, type ReactNode } from 'react';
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

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback: (retry: () => void, reference: string | undefined) => ReactNode;
  onError?: ((error: unknown) => void) | undefined;
  incident?: UiIncident | undefined;
}

interface ErrorBoundaryState {
  hasError: boolean;
  reference: string | undefined;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false, reference: undefined };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true, reference: undefined };
  }

  override componentDidCatch(error: unknown): void {
    const { incident, onError } = this.props;
    const reference = incident && tryRecordFailureReference({ ...incident, error }, { reporter: incident.reporter });
    if (reference) this.setState({ reference });
    orFallbackSync({ work: () => onError?.(error), step: 'Notify UI render observer', fallback: undefined });
  }

  private retry = (): void => this.setState({ hasError: false, reference: undefined });

  override render(): ReactNode {
    if (this.state.hasError) return this.props.fallback(this.retry, this.state.reference);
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
  /** Host-owned recovery UI, called again if an incident reference becomes available. */
  fallback?: RecoveryFallback | undefined;
  /** Use when the owner needs to recreate resources or reload the page. */
  onRetry?: (() => void) | undefined;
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
  retryLabel = 'Try again',
  fallback,
  onRetry,
  useUiFailureReporterHook = useUiFailureReporter,
}: KitErrorBoundaryProps): ReactElement {
  const reporter = useUiFailureReporterHook();
  return (
    <ErrorBoundary
      onError={onError}
      incident={incident && { ...incident, reporter: incident.reporter ?? reporter }}
      fallback={(retry, reference) => {
        const reset = () => { onRetry?.(); retry(); };
        // A host fallback may intentionally return null for a failed optional subtree.
        if (fallback) return fallback(reference, reset);
        return (
          <div className="jini-kit-error" role="alert" data-testid="kit-error-boundary" data-kit-render-recovery="">
            <p className="jini-kit-error-text">{title}</p>
            {reference && <p>Error reference: {reference}</p>}
            <button type="button" className="jini-kit-error-retry" onClick={reset}>
              {retryLabel}
            </button>
          </div>
        );
      }}
    >
      {children}
    </ErrorBoundary>
  );
}
