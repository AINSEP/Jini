import type { OperationAttributes } from '@jini-ai/core/contracts/observability';
import { httpFallbackCopy, type ReportRouteInternalError, type RouteErrorPorts, type ServerApiError } from '@jini-ai/core/contracts/server';
import { runOperation, UNAVAILABLE_ERROR_ID, type ErrorReporter, type OperationRunResult, type OperationVerdict } from '@jini-ai/core/errors/reporter';
import { isAbortError } from '@jini-ai/core/text';

/** A disconnected client receives no reply. 499 is only an operation label. */
export const CLIENT_DISCONNECTED: OperationVerdict = { outcome: 'cancelled', failed: false, attributes: { 'http.status_code': 499 } };

export function disconnectVerdict({ signal, error }: { signal: AbortSignal; error: unknown }, _optional: Record<string, never> = {}): OperationVerdict | undefined {
  // A genuine failure after disconnect still needs to be recorded.
  return signal.aborted && (error === signal.reason || isAbortError({ error })) ? CLIENT_DISCONNECTED : undefined;
}

/** Use only the registered pattern for telemetry. A request URL can carry IDs and secrets. */
export function httpRouteAttributes({ method, path }: { method: string; path: string }, _optional: Record<string, never> = {}): { 'http.method': string; 'http.route': string } {
  return { 'http.method': method.toUpperCase(), 'http.route': path };
}

export function runHttpRoute<T extends { verdict: OperationVerdict }>({ errors, signal, attributes, work }: {
  errors: RouteErrorPorts; signal: AbortSignal; attributes: ReturnType<typeof httpRouteAttributes>; work: () => Promise<T>;
}, _optional: Record<string, never> = {}): Promise<OperationRunResult<T>> {
  const { 'http.method': method, 'http.route': path } = attributes;
  return runOperation({
    deps: errors, operation: 'http.route', scope: 'http', step: `Handle ${method} ${path}`, fallback: httpFallbackCopy({ method }),
    attributes, work, classify: (tagged) => tagged.verdict, settle: (error) => disconnectVerdict({ signal, error }),
  }, { audience: 'anonymous' });
}

/** A broken reporter cannot replace the failure being answered. Preserve the transport's record options. */
export function recordHttpFailure({ reporter, error, step }: {
  reporter: Pick<ErrorReporter, 'record'>; error: unknown; step: string;
}, options?: { attributes?: OperationAttributes }): string {
  try {
    const report = { error, step, operation: 'http.route' };
    return (options ? reporter.record(report, options) : reporter.record(report)).errorId;
  } catch {
    return UNAVAILABLE_ERROR_ID;
  }
}

/** Route fields that are fixed, low-cardinality labels and may become record attributes. Anything
 *  else a route put on its report (a request body, a path, a user name) stays out of telemetry. */
const BOUNDED_REPORT_FIELDS = ['runId', 'batchId', 'source', 'provider', 'operation'] as const;

/** Copies only the allow-listed fields whose value is a string; the reporter further drops any
 *  value that is not a short fixed-shape label. */
function boundedReportAttributes({ report }: { readonly report: object }): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const field of BOUNDED_REPORT_FIELDS) {
    const value = (report as Record<string, unknown>)[field];
    if (typeof value === 'string') attributes[field] = value;
  }
  return attributes;
}

/**
 * The reporter-mode `reportInternalError` an in-route caller uses for an incident it handles itself
 * (it returns `err(...)` instead of throwing). The host's reporter owns the one record and tracker
 * report under one error ID; the caller gets its plain words with that ID appended and as
 * `requestId`. The boundary then classifies the returned `INTERNAL_ERROR` as `failed` without
 * reporting it again.
 *
 * The legacy `onInternalError` sink in the compatibility second argument is ignored on purpose:
 * a host in reporter mode must never get both a sink call and a record for one failure.
 * @param required.reporter The host's one reporter; only `record` is used.
 * @returns A `ReportRouteInternalError` with the same call shape as the legacy reporter.
 * @complexity O(1) per call besides the reporter.
 */
export function createReporterRouteInternalError(
  { reporter }: { readonly reporter: Pick<ErrorReporter, 'record'> },
  _optional: Record<string, never> = {},
): ReportRouteInternalError {
  return ({ report, logSource, message }): ServerApiError => {
    const { errorId } = reporter.record(
      { error: report.error, step: logSource, operation: 'http.route' },
      { attributes: boundedReportAttributes({ report }) },
    );
    return { code: 'INTERNAL_ERROR', message: `${message} (error ${errorId})`, requestId: errorId };
  };
}
