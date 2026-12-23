/** @file The route a page sends its measurements and errors to, with the batch shape that
 * `createBrowserObservabilityPort` sends. */
import {
  browserObservabilityBatchBytes, type ErrorOrigin, type ObservabilityPort,
} from '@jini-ai/core/contracts/observability';
import type { ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import { batchCheck } from './browser-events.js';
import { deliverBatch } from './browser-deliver.js';
import { InvalidValue } from './check.js';
import { jsonBody, RouteRefusal, type RouteDefinition } from './respond.js';

export interface BrowserIngestOptions {
  /** Where the measurements go, usually the server part's `recorder.observability`. */
  readonly observability: ObservabilityPort;
  /** Where page paints go, usually the server part's `recorder`. Absent drops them. */
  readonly signals?: ObservabilitySignalSink | undefined;
  /** Saved as the origin of every error sent here, whatever the page says. @default 'page' */
  readonly errorOrigin?: ErrorOrigin | undefined;
  readonly now?: (() => number) | undefined;
}

export function browserIngestRoute(options: BrowserIngestOptions): RouteDefinition {
  const { observability, signals, errorOrigin = 'page', now = Date.now } = options;
  const check = batchCheck(now);
  const accept = (body: unknown) => {
    try {
      return check(body, 'events');
    } catch (error) {
      if (!(error instanceof InvalidValue)) throw error;
      // Refuse a malformed batch before recording any of its events.
      throw new RouteRefusal({ status: 400, code: 'observability_invalid_batch', message: error.message });
    }
  };
  return {
    id: 'browser_measurements', path: '/browser', method: 'POST', access: 'ingest',
    answer: async request => {
      const events = accept(await jsonBody({ request, maxBytes: browserObservabilityBatchBytes }));
      const receipts = await deliverBatch({ observability, signals, errorOrigin, now }, events);
      return { accepted: events.length, receipts };
    },
  };
}
