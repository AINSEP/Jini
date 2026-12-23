import { useCallback, useRef } from 'react';
import { AdminApiError, describeApiError } from '@jini-ai/core/admin-runtime';
import { formatIncidentCopy } from '@jini-ai/core/errors/reporter';
import { decodeApiError } from '@jini-ai/protocol';
import { uiActionFailure, useUiFailureReporter } from '../../../../react/components/KitErrorBoundary.js';

export interface SourceFailure {
  error: unknown;
  /** The sentence shown when the error carries no words meant for people. */
  fallback: string;
  step: string;
  operation: string;
}

/**
 * Why a source port call failed, in words safe to show. A host API error and a refusal the failure
 * reporter recognises show their own text; a raw exception shows `fallback`, so no internal text
 * reaches the screen. The error id follows whenever there is one.
 */
export function useSourceFailureCopy(): (failure: SourceFailure) => string {
  const reporter = useUiFailureReporter();
  // Read at failure time: a host that rebuilds its reporter on each render must not re-run the load.
  const reporterRef = useRef(reporter);
  reporterRef.current = reporter;
  return useCallback(({ error, fallback, step, operation }: SourceFailure) => {
    if (!(error instanceof AdminApiError)) {
      return uiActionFailure({ error, message: fallback, step, operation }, { reporter: reporterRef.current });
    }
    const message = describeApiError({ e: error, fallback });
    const { errorId } = decodeApiError({ body: error.body });
    return formatIncidentCopy({ message, reference: errorId !== undefined && message.includes(errorId) ? undefined : errorId });
  }, []);
}
