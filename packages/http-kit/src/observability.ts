import { runWithRequestIncidents } from '@jini-ai/core/errors/request-incidents';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express, Request, RequestHandler } from 'express';
// Structural port satisfied by diagnostics/observability, with host-owned logging and tracing.
import { QUIET_REQUEST_HEADER, TEST_RUN_NAME_HEADER, readTestRunHeaders, type ObservabilityPort, type RequestSpanAttributes, type RequestTrackingOptions, type TrackerScope } from '@jini-ai/core/contracts/observability';
import { runInTracker, settleTracker, startTrackedLifecycle } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';

/** Log request completions only when explicitly enabled, either all or above a threshold.
 * Structured sinks retain correlation fields; the default console gets only the compact message.
 * Missing or invalid thresholds disable slow logging; zero is supported. Duration must exceed it.
 * Callers supply elapsed monotonic time and bounded route patterns, never raw request data.
 * @complexity O(1) per completion, excluding the injected logger.
 */
export function logCompletedRequest(
  required: { requestId: string; method: string; routePattern: string; statusCode: number; durationMs: number },
  { logger, logRequests = false, slowRequestMs }: {
    logger?: Pick<Logger, 'info'>; logRequests?: boolean; slowRequestMs?: number;
  } = {},
): void {
  const logSlowRequest = slowRequestMs !== undefined && Number.isFinite(slowRequestMs)
    && slowRequestMs >= 0 && required.durationMs > slowRequestMs;
  if (!logRequests && !logSlowRequest) return;
  const { statusCode, method, routePattern, durationMs, requestId } = required;
  const message = `http ${statusCode} ${method} ${routePattern} ${Math.round(durationMs)}ms req=${requestId}`;
  if (logger) logger.info({ message }, { meta: { ...required } });
  else createConsoleLogger({ prefix: '' }).info({ message });
}

const UNMATCHED = 'unmatched';
const routePattern = Symbol('http.route');
const databaseWork = Symbol('db.work');
type MarkedResponse = { [routePattern]?: string; [databaseWork]?: RequestSpanAttributes };

/** Label a response from a registered route. Mounted routers can supply their full template. */
export function markRequestRoute(
  { response, pattern }: { response: object; pattern: string },
  _optional: Record<string, never> = {},
): void {
  (response as MarkedResponse)[routePattern] = pattern;
}

/** Reports the database work a request did, as measured by the host. Call it before the response ends. */
export function markRequestDatabaseWork(
  { response, calls, totalMs }: { response: object; calls: number; totalMs: number },
  _optional: Record<string, never> = {},
): void {
  (response as MarkedResponse)[databaseWork] = { 'db.query_count': calls, 'db.query_time_ms': totalMs };
}

function expressRoute(req: Request): string {
  // Express exposes a registered local path, but baseUrl is a concrete request prefix.
  const local: unknown = req.route?.path;
  return typeof local === 'string' ? local : UNMATCHED;
}

function requestTrackingOptions(headers: IncomingMessage['headers'] | undefined, enabled: boolean): RequestTrackingOptions | undefined {
  const traceparent = headers?.traceparent;
  if (typeof traceparent !== 'string') return undefined;
  // Ordinary requests keep distributed tracing even when the host does not admit test labels.
  const test = enabled ? readTestRunHeaders(traceparent, headers?.[TEST_RUN_NAME_HEADER]) : undefined;
  return test === undefined ? { traceparent } : { traceparent, testRunName: test.name };
}

/** Starts raw Node request telemetry; call the dispatcher in the returned scope. An incoming
 * `traceparent` header is handed to the port, which decides whether it is valid. */
export function trackNodeRequest(
  { incoming, out, observability }: {
    incoming: Pick<IncomingMessage, 'method'> & Partial<Pick<IncomingMessage, 'headers'>>; out: ServerResponse;
    observability: Pick<ObservabilityPort, 'trackRequest'>;
  },
  { fallbackRoute = () => UNMATCHED, testRunCorrelation = false }: { fallbackRoute?: () => string; testRunCorrelation?: boolean | undefined } = {},
): TrackerScope {
  const request = { method: incoming.method ?? 'UNKNOWN', path: UNMATCHED };
  const options = requestTrackingOptions(incoming.headers, testRunCorrelation);
  const tracker = startTrackedLifecycle({ start: () => options === undefined
    ? observability.trackRequest(request) : observability.trackRequest(request, options) });
  if (tracker) attachTracking({ out, tracker, fallbackRoute });
  return { run: (work) => runInTracker({ tracker, work }) };
}

function attachTracking({ out, tracker, fallbackRoute }: {
  out: ServerResponse; tracker: ReturnType<ObservabilityPort['trackRequest']>; fallbackRoute: () => string;
}): void {
  const finish = (): void => complete(out.statusCode);
  const close = (): void => complete(out.writableFinished ? out.statusCode : 499);
  const complete = (statusCode: number): void => {
    out.off('finish', finish);
    out.off('close', close);
    const { [routePattern]: route = fallbackRoute(), [databaseWork]: attributes } = out as MarkedResponse;
    const quiet = out.getHeader(QUIET_REQUEST_HEADER) === undefined ? {} : { quietWhenFast: true };
    settleTracker({ end: () => tracker.end({ statusCode, routePattern: route, ...(attributes ? { attributes } : {}), ...quiet }) });
  };
  out.once('finish', finish);
  out.once('close', close);
  if (out.destroyed || out.writableFinished) close();
}

/** Track the response once, including premature disconnects, and scope downstream work. */
export function createRequestTrackingMiddleware(
  { observability }: { observability: Pick<ObservabilityPort, 'trackRequest'> },
  options: { testRunCorrelation?: boolean | undefined } = {},
): RequestHandler {
  return (req, res, next) => {
    trackNodeRequest({ incoming: req, out: res, observability }, { ...options, fallbackRoute: () => expressRoute(req) }).run(() => runWithRequestIncidents({ work: next }));
  };
}

/** Mount first, before serving gates and routes, so refusals and unmatched requests are measured. */
export function applyRequestTracking(
  { app, observability }: { app: Express; observability: Pick<ObservabilityPort, 'trackRequest'> },
  options: { testRunCorrelation?: boolean | undefined } = {},
): void {
  app.use(createRequestTrackingMiddleware({ observability }, options));
}
