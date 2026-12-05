import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { BrowserTelemetry } from './telemetry.js';

interface ReactErrorInfo {
  componentStack?: string | undefined;
  errorBoundary?: unknown;
}

/** Allows a recovery boundary to own its incident while keeping root diagnostics for other faults. */
export function createReactRootErrorHandlers(
  { telemetry, report }: {
    telemetry: Pick<BrowserTelemetry, 'reportError'>;
    report: (required: { error: unknown }, optional?: Record<string, never>) => void;
  },
  { ownsCaughtError }: { ownsCaughtError?: (info: ReactErrorInfo) => boolean } = {},
): {
  onCaughtError: (error: unknown, info: ReactErrorInfo) => void;
  onUncaughtError: (error: unknown, info: ReactErrorInfo) => void;
} {
  /**
   * Preserves the host's error reporting when overriding React's root handlers, then sends telemetry.
   * The telemetry call runs even if reporting throws; reporting errors still propagate to the caller.
   */
  const handle = (error: unknown, { componentStack }: ReactErrorInfo): void => {
    // Reporting failures are now contained so React can continue recovery.
    orFallbackSync({ work: () => report({ error }), step: 'Log React root failure', fallback: undefined });
    orFallbackSync({
      work: () => telemetry.reportError({ error, componentStack }),
      step: 'Report React root failure',
      fallback: undefined,
    });
  };
  return {
    onCaughtError(error, info) {
      const owned = orFallbackSync({ work: () => ownsCaughtError?.(info), step: 'Resolve React incident owner', fallback: false });
      if (!owned) handle(error, info);
    },
    onUncaughtError: handle,
  };
}
