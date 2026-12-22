import type { RouteMountOptions } from './types.js';
import type { OperationAttributes } from '@jini-ai/core/contracts/observability';
import { httpFallbackCopy, recordRouteFault, recordRouteIncident, type ReportRouteInternalError, type RouteErrorPorts, type ServerApiError } from '@jini-ai/core/contracts/server';
import { runOperation, type ErrorReporter, type OperationRunResult, type OperationVerdict } from '@jini-ai/core/errors/reporter';
import { isAbortError } from '@jini-ai/core/text';

/** A disconnected client receives no reply. 499 is only an operation label. */
export const CLIENT_DISCONNECTED: OperationVerdict = { outcome: 'cancelled', failed: false, attributes: { 'http.status_code': 499 } };

export function disconnectVerdict({ signal, error }: { signal: AbortSignal; error: unknown }, _optional: Record<string, never> = {}): OperationVerdict | undefined {
  // A genuine failure after disconnect still needs to be recorded.
  return signal.aborted && (error === signal.reason || isAbortError({ error })) ? CLIENT_DISCONNECTED : undefined;
}

/** Use only the registered pattern for telemetry. A request URL can carry IDs and secrets. */
export function httpRouteAttributes({ method, path }: { method: string; path: string }, {
  params, operationTemplates,
}: { params?: Readonly<Record<string, unknown>>; operationTemplates?: RouteMountOptions['operationTemplates'] } = {}): { 'http.method': string; 'http.route': string } {
  const key = operationTemplates && params?.[operationTemplates.parameter];
  // A request value selects a registered label but never becomes the label itself.
  const template = typeof key === 'string' && operationTemplates && Object.hasOwn(operationTemplates.templates, key)
    ? operationTemplates.templates[key] : undefined;
  return { 'http.method': method.toUpperCase(), 'http.route': template ?? path };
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
  return recordRouteFault({ error, step, reporter }, { ...(options?.attributes ? { attributes: options.attributes } : {}) });
}

type HostFailure = { reporter: Pick<ErrorReporter, 'record'>; error: unknown; step: string };

/**
 * For a host error policy that threw while its failure is forwarded to Express. A policy that threw
 * the error it was given replaced nothing: the host's handler owns that failure, so nothing is
 * recorded here. A falsy value is still recorded, because Express's `next` does not treat it as one.
 */
export function recordReplacedFailure({ reporter, error, policyError, step }: HostFailure & { policyError: unknown }, options?: { attributes?: OperationAttributes }): void {
  if (policyError !== error || !error) recordHttpFailure({ reporter, error, step }, options);
}

/** Lets the host policy answer a failed write. Whatever it throws goes on to Express. */
export function runForwardingPolicy({ policy, reporter, error, step }: HostFailure & { policy: () => void }, options?: { attributes?: OperationAttributes }): void {
  try {
    policy();
  } catch (policyError) {
    recordReplacedFailure({ reporter, error, policyError, step }, options);
    throw policyError;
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
  return ({ report, logSource, message }): ServerApiError => recordRouteIncident({
    error: report.error, step: logSource, message, reporter,
  }, { attributes: boundedReportAttributes({ report }) });
}
