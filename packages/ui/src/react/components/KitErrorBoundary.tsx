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
import { NOOP_OPERATION_TRACKER, type ErrorReporter } from '@jini-ai/core/errors/reporter';

type UiReporter = Pick<ErrorReporter, 'record'> & Partial<Pick<ErrorReporter, 'describe'>>;
type UiIncident = { step: string; operation: string; reporter?: UiReporter | undefined };
const UiReporterContext = createContext<UiReporter | undefined>(undefined);

export function UiFailureProvider({ reporter, children }: { reporter: UiReporter; children: ReactNode }): ReactElement {
  return <UiReporterContext.Provider value={reporter}>{children}</UiReporterContext.Provider>;
}

export function useUiFailureReporter(): UiReporter | undefined {
  return useContext(UiReporterContext);
}

export function uiActionFailure(
  { error, step, operation, message }: { error: unknown; step: string; operation: string; message: string },
  { reporter }: { reporter?: UiReporter | undefined } = {},
): string {
  const failure = orFallbackSync({
    work: () => reporter?.describe?.({
      error, step, operation, scope: operation.split('.', 1)[0]!, tracker: NOOP_OPERATION_TRACKER,
      fallback: { message, action: '' },
    }),
    step: 'Classify UI action failure',
    fallback: undefined,
  });
  if (failure?.kind === 'refusal') {
    const { message: refusal } = failure.error;
    return refusal;
  }
  // A classified incident already has an owner. Record only when the port did not classify it.
  const reference = failure ? failure.receipt?.errorId : recordUiIncident({ error, step, operation }, { reporter });
  return reference ? `${message} (error ${reference})` : message;
}

export function recordUiIncident(
  { error, step, operation }: Omit<UiIncident, 'reporter'> & { error: unknown },
  { reporter }: { reporter?: UiReporter | undefined } = {},
): string | undefined {
  return orFallbackSync({
    work: () => reporter?.record({ error, step, operation }).receipt?.errorId,
    step: 'Report UI incident',
    fallback: undefined,
  });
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
    const reference = incident && recordUiIncident({ ...incident, error }, { reporter: incident.reporter });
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

export interface KitErrorBoundaryProps {
  children: ReactNode;
  /**
   * Called with the caught error, e.g. to forward it to an analytics sink.
   * Defaults to a no-op — the boundary still recovers locally either way.
   * The callback is now optional without an explicit default, and observer failures are contained.
   */
  onError?: (error: unknown) => void;
  /** Uses the host reporter or the nearest UI failure provider. */
  incident?: UiIncident | undefined;
  title?: string;
  retryLabel?: string;
  /** Use when the owner needs to recreate resources or reload the page. */
  onRetry?: (() => void) | undefined;
  useUiFailureReporterHook?: typeof useUiFailureReporter;
}

export function KitErrorBoundary({
  children,
  onError,
  incident,
  title = 'Something went wrong loading this view.',
  retryLabel = 'Try again',
  onRetry,
  useUiFailureReporterHook = useUiFailureReporter,
}: KitErrorBoundaryProps): ReactElement {
  const reporter = useUiFailureReporterHook();
  return (
    <ErrorBoundary
      onError={onError}
      incident={incident && { ...incident, reporter: incident.reporter ?? reporter }}
      fallback={(retry, reference) => (
        <div className="jini-kit-error" role="alert" data-testid="kit-error-boundary" data-kit-render-recovery="">
          <h2 className="jini-kit-error-text">{title}</h2>
          {reference && <p>{reference}</p>}
          <button type="button" className="jini-kit-error-retry" onClick={onRetry ?? retry}>
            {retryLabel}
          </button>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
