import { recordFinishedOperation, type FinishedOperation, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { settleTracker } from '@jini-ai/core/errors/idioms';
import type { PageEnvironment } from './paint.js';

export interface PageTimingClock {
  /** Monotonic milliseconds, for durations. */
  now(): number;
  /** Epoch milliseconds, for `startedAt`. */
  wall(): number;
}

/** The fields of a Navigation Timing entry that `page.load` reads. */
export interface PageNavigationEntry {
  readonly startTime: number;
  readonly requestStart: number;
  readonly responseStart: number;
  readonly domContentLoadedEventEnd: number;
  readonly loadEventEnd: number;
  readonly transferSize: number;
}

export interface LongTask {
  readonly startTime: number;
  readonly duration: number;
}

/** What page timings read from the browser. Each subscription returns its own remover. */
export interface PagePerformance {
  readonly timeOrigin: number;
  navigationEntry(required: Record<string, never>): PageNavigationEntry | undefined;
  /** Runs `run` once, after the load event has finished. */
  whenLoaded(input: { run: () => void }): () => void;
  observeLongTasks(input: { onTask: (task: LongTask) => void }): () => void;
}

export interface PageView {
  /** The page's real content is on screen. */
  ready(required?: Record<string, never>): void;
  failed(input: { code: string }): void;
  /** The person left before the content arrived. */
  abandon(required?: Record<string, never>): void;
}

export interface PageTimings {
  /**
   * `name` is a route pattern chosen by the host, never the raw address. `navigatedAt` is the
   * `event.timeStamp` of the click or key press that started the change; without it, timing starts now.
   */
  startView(input: { name: string; navigatedAt?: number | undefined }): PageView;
  /** Removes every listener. Views still open record nothing afterwards. */
  dispose(required?: Record<string, never>): void;
}

export interface CreatePageTimingsOptions {
  readonly observability: ObservabilityPort;
  readonly clock?: PageTimingClock | undefined;
  readonly performance?: PagePerformance | undefined;
}

const LONG_TASK_MS = 200;

const nothing = (): void => {};

/** The page's globals, typed by the parts read, so this compiles without the DOM library. */
const browserPage = (): PageEnvironment => globalThis as unknown as PageEnvironment;

function browserWhenLoaded({ run }: { run: () => void }): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // `loadEventEnd` is still zero inside the load handler, hence the extra turn.
  const later = () => { timer = setTimeout(run, 0); };
  if (browserPage().document?.readyState === 'complete') later();
  else browserPage().addEventListener?.('load', later, { once: true });
  return () => {
    browserPage().removeEventListener?.('load', later);
    if (timer !== undefined) clearTimeout(timer);
  };
}

function browserObserveLongTasks({ onTask }: { onTask: (task: LongTask) => void }): () => void {
  const Observer = browserPage().PerformanceObserver;
  if (!Observer?.supportedEntryTypes?.includes('longtask')) return nothing;
  const observer = new Observer(list => list.getEntries().forEach(onTask));
  observer.observe({ entryTypes: ['longtask'] });
  return () => observer.disconnect();
}

function browserPerformance(_required: Record<string, never>): PagePerformance {
  return {
    timeOrigin: globalThis.performance?.timeOrigin ?? 0,
    navigationEntry: () => browserPage().performance?.getEntriesByType('navigation')[0] as PageNavigationEntry | undefined,
    whenLoaded: browserWhenLoaded,
    observeLongTasks: browserObserveLongTasks,
  };
}

const browserClock: PageTimingClock = { now: () => globalThis.performance.now(), wall: () => Date.now() };

const whole = (ms: number): number => Math.max(0, Math.round(ms));

function pageLoadTiming({ entry, timeOrigin }: { entry: PageNavigationEntry; timeOrigin: number }): FinishedOperation {
  const load = whole(entry.loadEventEnd - entry.startTime);
  return {
    kind: 'page',
    name: 'page.load',
    startedAt: timeOrigin + entry.startTime,
    durationMs: load,
    outcome: 'loaded',
    failed: false,
    attributes: {
      server_wait_ms: whole(entry.responseStart - entry.requestStart),
      dom_ready_ms: whole(entry.domContentLoadedEventEnd - entry.startTime),
      load_ms: load,
      transfer_bytes: entry.transferSize,
    },
  };
}

/** When a view began: the navigation's own time when the host has it, otherwise now. */
function viewStart({ clock, navigatedAt }: { clock: PageTimingClock; navigatedAt: number | undefined }) {
  const now = clock.now();
  const at = navigatedAt === undefined ? now : Math.min(navigatedAt, now);
  return { at, startedAt: clock.wall() - (now - at) };
}

/** Subscribes without letting a browser that refuses reach the page. */
function subscribe({ start }: { start: () => () => void }): () => void {
  let stop = nothing;
  settleTracker({ end: () => { stop = start(); } });
  return stop;
}

/**
 * Measures the first load, in-app page changes and long tasks, and hands each finished
 * measurement to the port. Nothing here throws into the page.
 */
export function createPageTimings(
  { observability, clock = browserClock, performance = browserPerformance({}) }: CreatePageTimingsOptions,
  _optional: Record<string, never> = {},
): PageTimings {
  let disposed = false;
  const record = (build: () => FinishedOperation | undefined) => {
    if (disposed) return;
    settleTracker({ end: () => {
      const operation = build();
      if (operation !== undefined) recordFinishedOperation({ port: observability, operation });
    } });
  };

  const stopLoad = subscribe({ start: () => performance.whenLoaded({ run: () => record(() => {
    const entry = performance.navigationEntry({});
    return entry === undefined ? undefined : pageLoadTiming({ entry, timeOrigin: performance.timeOrigin });
  }) }) });

  const stopTasks = subscribe({ start: () => performance.observeLongTasks({ onTask: task => {
    if (task.duration <= LONG_TASK_MS) return;
    record(() => ({
      kind: 'long-task', name: 'page.long_task', startedAt: performance.timeOrigin + task.startTime,
      durationMs: whole(task.duration), outcome: 'completed', failed: false,
    }));
  } }) });

  function startView({ name, navigatedAt }: { name: string; navigatedAt?: number | undefined }): PageView {
    let started: { at: number; startedAt: number } | undefined;
    settleTracker({ end: () => { started = viewStart({ clock, navigatedAt }); } });
    const finish = ({ outcome, code }: { outcome: string; code?: string }) => {
      const open = started;
      if (open === undefined) return;
      started = undefined;
      record(() => ({
        kind: 'view', name, startedAt: open.startedAt, durationMs: whole(clock.now() - open.at),
        outcome, failed: code !== undefined,
        ...(code === undefined ? {} : { attributes: { error_code: code } }),
      }));
    };
    return {
      ready: () => finish({ outcome: 'ready' }),
      failed: ({ code }) => finish({ outcome: 'failed', code }),
      abandon: () => finish({ outcome: 'abandoned' }),
    };
  }

  function dispose(_required: Record<string, never> = {}): void {
    if (disposed) return;
    disposed = true;
    settleTracker({ end: stopLoad });
    settleTracker({ end: stopTasks });
  }

  return { startView, dispose };
}
