import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { ADMIN_RECOVERY_OWNER } from '../core/react/recovery-owner.js';
import type { BrowserTelemetry } from './telemetry.js';

interface ReactErrorInfo {
  componentStack?: string | undefined;
  errorBoundary?: unknown;
}

function isOwnedAdminRecovery(boundary: unknown): boolean {
  return typeof boundary === 'object' && boundary !== null && ADMIN_RECOVERY_OWNER in boundary && boundary[ADMIN_RECOVERY_OWNER] === true;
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
   * Previous contract: The telemetry call runs even if reporting throws; reporting errors still propagate to the caller.
   * Telemetry still runs after a reporting error, and both calls now contain observer failures.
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
      const owned = orFallbackSync({
        work: () => isOwnedAdminRecovery(info.errorBoundary) || ownsCaughtError?.(info),
        step: 'Resolve React incident owner',
        fallback: false,
      });
      if (!owned) handle(error, info);
    },
    onUncaughtError: handle,
  };
}
