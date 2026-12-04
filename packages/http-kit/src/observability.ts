import type { Express, Request, RequestHandler } from 'express';
// Structural port satisfied by diagnostics/observability, with host-owned logging and tracing.
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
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
type MarkedResponse = { [routePattern]?: string };

/** Label a response from a registered route. Mounted routers can supply their full template. */
export function markRequestRoute(
  { response, pattern }: { response: object; pattern: string },
  _optional: Record<string, never> = {},
): void {
  (response as MarkedResponse)[routePattern] = pattern;
}

function requestRoute({ req, response }: { req: Request; response: MarkedResponse }): string {
  if (response[routePattern] !== undefined) return response[routePattern];
  // Express exposes a registered local path, but baseUrl is a concrete request prefix.
  const local: unknown = req.route?.path;
  return typeof local === 'string' ? local : UNMATCHED;
}

/** Track the response once, including premature disconnects, and scope downstream work. */
export function createRequestTrackingMiddleware(
  { observability }: { observability: Pick<ObservabilityPort, 'trackRequest'> },
  _optional: Record<string, never> = {},
): RequestHandler {
  return (req, res, next) => {
    const tracker = startTrackedLifecycle({ start: () => observability.trackRequest({ method: req.method, path: UNMATCHED }) });
    if (!tracker) { next(); return; }
    const finish = () => complete(res.statusCode);
    const close = () => complete(res.writableFinished ? res.statusCode : 499);
    const complete = (statusCode: number): void => {
      res.off('finish', finish);
      res.off('close', close);
      settleTracker({ end: () => tracker.end({ statusCode, routePattern: requestRoute({ req, response: res as MarkedResponse }) }) });
    };
    res.once('finish', finish);
    res.once('close', close);
    runInTracker({ tracker, work: next });
  };
}

/** Mount first, before serving gates and routes, so refusals and unmatched requests are measured. */
export function applyRequestTracking(
  { app, observability }: { app: Express; observability: Pick<ObservabilityPort, 'trackRequest'> },
  _optional: Record<string, never> = {},
): void {
  app.use(createRequestTrackingMiddleware({ observability }));
}
