/** @file `@jini-ai/observability/browser`: what a page measures about itself, handed to recorders the
 * host supplies. It belongs in the page only; a server must never load it. */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { PagePaintSignal } from '@jini-ai/core/contracts/observability-module';
import { settleTracker } from '@jini-ai/core/errors/idioms';
import { exportSafeRoute } from '@jini-ai/core/redaction';
import type { BrowserActivity } from '../browser-activity.js';
import { recordPageClicks } from './dead-clicks.js';
import { localError } from '../local-error.js';
import { isResizeNotice } from '../resize-notice.js';
import { createPagePaintRecorder, type PageEnvironment, type PageEvent } from './paint.js';
import { createPageTimings, type CreatePageTimingsOptions, type PageTimings } from './timings.js';

export * from './paint.js';
export * from './timings.js';
export { createBrowserActivity, type BrowserActivity, type BrowserActivityLabels, type BrowserActivityStep } from '../browser-activity.js';

export interface PageRecording extends PageTimings {
  /** The app changed the page in place. */
  moved(input: { page: string }): void;
  /** A host-owned visible change that did not produce a regular DOM or navigation event. */
  changed(): void;
}

export interface RecordPageOptions {
  /** Takes the paint, interaction and layout-shift figures; `createBrowserObservabilityPort` has one. */
  /** The browser port's page-local trail. Controls can use data-observability-control. */
  readonly activity?: BrowserActivity | undefined;
  /** Time for an effect from an annotated control. Defaults to 750 ms. */
  readonly clickEffectWindowMs?: number | undefined;
  readonly signals?: { record(signal: PagePaintSignal): void } | undefined;
  readonly environment?: PageEnvironment | undefined;
  readonly clock?: CreatePageTimingsOptions['clock'];
  readonly performance?: CreatePageTimingsOptions['performance'];
}

// Page and frame listeners can overlap. Two events with the same thrown value are still distinct.
const windowReports = new WeakMap<PageEvent, WeakSet<ObservabilityPort>>();

function firstDelivery(event: PageEvent, port: ObservabilityPort): boolean {
  const ports = windowReports.get(event) ?? new WeakSet<ObservabilityPort>();
  if (ports.has(port)) return false;
  ports.add(port);
  windowReports.set(event, ports);
  return true;
}

/** Reports the uncaught errors of one window without taking them over: the browser still shows each in
 * its console. `recordPage` watches the page's own; a host calls this for each frame it loads.
 * @returns Detaches the listeners. */
export function recordWindowErrors({ observability, environment }: { observability: ObservabilityPort; environment: PageEnvironment },
  { currentPage }: { currentPage?: () => string } = {},
): () => void {
  const report = ({ error, operation }: { error: unknown; operation: string }): void => {
    settleTracker({ end: () => {
      const route = exportSafeRoute(currentPage?.());
      return observability.reportError({ error: localError(error), context: {
        operation, origin: 'window', ...(route === undefined ? {} : { attributes: { 'page.route': route } }),
      } });
    } });
  };
  const onError = (event: PageEvent): void => {
    const { error, message } = event;
    if (isResizeNotice({ error, message }) || !firstDelivery(event, observability)) return;
    report({ error: error ?? message, operation: 'window.error' });
  };
  const onRejection = (event: PageEvent): void => {
    if (firstDelivery(event, observability)) report({ error: event.reason, operation: 'window.unhandled_rejection' });
  };
  environment.addEventListener?.('error', onError);
  environment.addEventListener?.('unhandledrejection', onRejection);
  return () => {
    environment.removeEventListener?.('error', onError);
    environment.removeEventListener?.('unhandledrejection', onRejection);
  };
}

/** Records page load, views, long tasks, paint figures and window errors until `dispose`.
 * `page` is a route pattern chosen by the host, never the raw address. */
export function recordPage(
  { observability, page }: { observability: ObservabilityPort; page: string },
  { signals, activity, clickEffectWindowMs, environment = globalThis as unknown as PageEnvironment, clock, performance }: RecordPageOptions = {},
): PageRecording {
  const timings = createPageTimings({ observability, clock, performance });
  const paint = signals ? createPagePaintRecorder({ signals, page }, { environment }) : undefined;
  let currentPage = page;
  const stopErrors = recordWindowErrors({ observability, environment }, { currentPage: () => currentPage });
  const clicks = recordPageClicks({ environment, observability, activity }, { effectWindowMs: clickEffectWindowMs });
  const view = (label: string) => activity?.record({ kind: 'page', label });
  view(page);
  return {
    startView: timings.startView,
    moved: input => { currentPage = input.page; clicks.changed(); view(input.page); paint?.moved(input); },
    changed: clicks.changed,
    dispose: () => {
      timings.dispose();
      paint?.dispose();
      stopErrors();
      clicks.dispose();
    },
  };
}
