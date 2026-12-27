/** @file `@jini-ai/observability/browser`: what a page measures about itself, handed to recorders the
 * host supplies. It belongs in the page only; a server must never load it. */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { PagePaintSignal } from '@jini-ai/core/contracts/observability-module';
import { settleTracker } from '@jini-ai/core/errors/idioms';
import type { BrowserActivity } from '../browser-activity.js';
import { localError } from '../local-error.js';
import { createPagePaintRecorder, type PageEnvironment, type PageEvent } from './paint.js';
import { createPageTimings, type CreatePageTimingsOptions, type PageTimings } from './timings.js';

export * from './paint.js';
export * from './timings.js';
export { createBrowserActivity, type BrowserActivity, type BrowserActivityLabels, type BrowserActivityStep } from '../browser-activity.js';

export interface PageRecording extends PageTimings {
  /** The app changed the page in place. */
  moved(input: { page: string }): void;
}

export interface RecordPageOptions {
  /** Takes the paint, interaction and layout-shift figures; `createBrowserObservabilityPort` has one. */
  /** The browser port's page-local trail. Controls can use data-observability-control. */
  readonly activity?: BrowserActivity | undefined;
  readonly signals?: { record(signal: PagePaintSignal): void } | undefined;
  readonly environment?: PageEnvironment | undefined;
  readonly clock?: CreatePageTimingsOptions['clock'];
  readonly performance?: CreatePageTimingsOptions['performance'];
}

/** Reports the uncaught errors of one window without taking them over: the browser still shows each in
 * its console. `recordPage` watches the page's own; a host calls this for each frame it loads.
 * @returns Detaches the listeners. */
export function recordWindowErrors({ observability, environment }: { observability: ObservabilityPort; environment: PageEnvironment }): () => void {
  const report = ({ error, operation }: { error: unknown; operation: string }): void => {
    settleTracker({ end: () => observability.reportError({ error: localError(error), context: { operation } }) });
  };
  const onError = ({ error, message }: PageEvent): void => report({ error: error ?? message, operation: 'window.error' });
  const onRejection = ({ reason }: PageEvent): void => report({ error: reason, operation: 'window.unhandled_rejection' });
  environment.addEventListener?.('error', onError);
  environment.addEventListener?.('unhandledrejection', onRejection);
  return () => {
    environment.removeEventListener?.('error', onError);
    environment.removeEventListener?.('unhandledrejection', onRejection);
  };
}

function recordControlClicks(environment: PageEnvironment, activity: BrowserActivity | undefined): () => void {
  if (activity === undefined) return () => {};
  const click = ({ target }: PageEvent) => {
    // No selector, text, form value or DOM path from the event becomes a label.
    if (typeof Element === 'undefined' || !(target instanceof Element)) return;
    const label = target.closest('[data-observability-control]')?.getAttribute('data-observability-control');
    if (label) activity.record({ kind: 'click', label });
  };
  environment.addEventListener?.('click', click, true);
  return () => environment.removeEventListener?.('click', click, true);
}

/** Records page load, views, long tasks, paint figures and window errors until `dispose`.
 * `page` is a route pattern chosen by the host, never the raw address. */
export function recordPage(
  { observability, page }: { observability: ObservabilityPort; page: string },
  { signals, activity, environment = globalThis as unknown as PageEnvironment, clock, performance }: RecordPageOptions = {},
): PageRecording {
  const timings = createPageTimings({ observability, clock, performance });
  const paint = signals ? createPagePaintRecorder({ signals, page }, { environment }) : undefined;
  const stopErrors = recordWindowErrors({ observability, environment });
  const stopClicks = recordControlClicks(environment, activity);
  const view = (label: string) => activity?.record({ kind: 'page', label });
  view(page);
  return {
    startView: timings.startView,
    moved: input => { view(input.page); paint?.moved(input); },
    dispose: () => {
      timings.dispose();
      paint?.dispose();
      stopErrors();
      stopClicks();
    },
  };
}
