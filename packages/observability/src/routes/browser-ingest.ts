import { settleTracker } from '@jini-ai/core/errors/idioms';
/** @file The route a page sends its measurements and errors to, with the batch shape that
 * `createBrowserObservabilityPort` sends. */
import {
  browserObservabilityBatchBytes, readTestRunHeaders, TEST_RUN_NAME_HEADER, type ErrorOrigin, type ObservabilityPort,
} from '@jini-ai/core/contracts/observability';
import type { ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import type { BrowserActivityLabels } from '../browser-activity.js';
import { batchCheck } from './browser-events.js';
import { deliverBatch } from './browser-deliver.js';
import { InvalidValue } from './check.js';
import { jsonBody, RouteRefusal, type RouteDefinition } from './respond.js';

export interface BrowserIngestOptions {
  /** Use test trace headers from the same-origin test browser. */
  readonly testRunCorrelation?: boolean;
  /** Where the measurements go, usually the server part's `recorder.observability`. */
  readonly observability: ObservabilityPort;
  /** Where page paints go, usually the server part's `recorder`. Absent drops them. It also counts
   * events of a kind this server does not know. */
  readonly signals?: ObservabilitySignalSink | undefined;
  /** Saved as the origin of every error sent here, whatever the page says. @default 'page' */
  readonly errorOrigin?: ErrorOrigin | undefined;
  /** Matches the browser port's alias scope when explicitly configured. Otherwise the ingress origin is used. */
  readonly appName?: string | undefined;
  /** Code-owned vocabulary shared with the page. The ingress discards all other activity labels. */
  readonly activityLabels?: BrowserActivityLabels | undefined;
  readonly now?: (() => number) | undefined;
}

function countBrowserLosses(signals: ObservabilitySignalSink | undefined, headers: Headers, skipped: number) {
  const dropped = Number(headers.get('x-jini-observability-dropped'));
  settleTracker({ end: () => {
    if (Number.isSafeInteger(dropped) && dropped > 0 && dropped <= 2147483647) signals?.countLost?.({ count: dropped, source: 'browser' });
    if (skipped > 0) signals?.countLost?.({ count: skipped });
  } }); /* Keep delivering accepted measurements. */
}

export function browserIngestRoute(options: BrowserIngestOptions): RouteDefinition {
  const { observability, signals, errorOrigin = 'page', now = Date.now } = options;
  const accept = (body: unknown, appName: string) => {
    try {
      return batchCheck(now, appName, options.activityLabels)(body, 'events');
    } catch (error) {
      if (!(error instanceof InvalidValue)) throw error;
      /* Preserve the refusal. */
      settleTracker({ end: () => signals?.countLost?.({ count: Array.isArray(body) ? body.length : 1, source: 'refused' }) });
      // Refuse a malformed batch before recording any of its events.
      throw new RouteRefusal({ status: 400, code: 'observability_invalid_batch', message: error.message });
    }
  };
  return {
    id: 'browser_measurements', path: '/browser', method: 'POST', access: 'ingest',
    answer: async request => {
      const body = await jsonBody({ request, maxBytes: browserObservabilityBatchBytes });
      const events = accept(body, options.appName ?? new URL(request.url).origin);
      // An accepted body is a list, and what it has beyond `events` are kinds nobody here can record.
      const skipped = (body as readonly unknown[]).length - events.length;
      countBrowserLosses(signals, request.headers, skipped);
      const testRun = options.testRunCorrelation === true
        ? readTestRunHeaders(request.headers.get('traceparent'), request.headers.get(TEST_RUN_NAME_HEADER)) : undefined;
      const receipts = await deliverBatch({ observability, signals, errorOrigin, now, testRun }, events);
      return { accepted: events.length, receipts };
    },
  };
}
