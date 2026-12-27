/** @file How one page view felt: paint, first-byte, interaction and layout-shift figures, sent once
 * when the page is left or hidden. A browser that cannot report a figure leaves it `null`. */
import type { PagePaintSignal } from '@jini-ai/core/contracts/observability-module';
import { settleTracker } from '@jini-ai/core/errors/idioms';

/** The fields read from the browser's performance entries. */
export interface PageEntry {
  readonly name: string;
  readonly startTime: number;
  readonly duration: number;
  readonly value?: number;
  readonly hadRecentInput?: boolean;
  readonly interactionId?: number;
  readonly responseStart?: number;
}

export interface PageObserver {
  observe(options: { type?: string; entryTypes?: string[]; buffered?: boolean; durationThreshold?: number }): void;
  takeRecords(): PageEntry[];
  disconnect(): void;
}

export interface PageEvent { readonly target?: unknown; readonly error?: unknown; readonly message?: string; readonly reason?: unknown }

/** The parts of `window` the page recording reads. Every member is optional, so outside a browser
 * nothing is recorded and nothing fails. */
export interface PageEnvironment {
  addEventListener?(type: string, listener: (event: PageEvent) => void, options?: boolean | { once: boolean }): void;
  removeEventListener?(type: string, listener: (event: PageEvent) => void, capture?: boolean): void;
  readonly document?: { readonly visibilityState: string; readonly readyState?: string };
  readonly PerformanceObserver?: {
    new (callback: (list: { getEntries(): PageEntry[] }) => void): PageObserver;
    readonly supportedEntryTypes?: readonly string[];
  };
  readonly performance?: { getEntriesByType(type: string): readonly PageEntry[] };
}

export interface PagePaintRecorder {
  /** The app changed the page in place: sends the view being left and starts the next one. */
  moved(input: { page: string }): void;
  dispose(required?: Record<string, never>): void;
}

interface View {
  page: string;
  navigation: 'first_load' | 'in_app';
  sent: boolean;
  firstContentMs: number | null;
  largestContentMs: number | null;
  interactionDelayMs: number | null;
  layoutShift: number | null;
  /** The run of layout shifts still open: less than 1 s apart and less than 5 s long. */
  shift: { first: number; last: number; total: number };
}

const whole = (ms: number): number => Math.max(0, Math.round(ms));

function newView({ page, navigation, shifts }: { page: string; navigation: View['navigation']; shifts: boolean }): View {
  return {
    page, navigation, sent: false, firstContentMs: null, largestContentMs: null, interactionDelayMs: null,
    layoutShift: shifts ? 0 : null, shift: { first: 0, last: 0, total: 0 },
  };
}

/** Cumulative layout shift is the worst run of shifts, not the sum of every shift. */
function addShift({ view, entry }: { view: View; entry: PageEntry }): void {
  if (entry.hadRecentInput) return;
  const { shift } = view;
  const joins = entry.startTime - shift.last < 1000 && entry.startTime - shift.first < 5000;
  shift.total = (joins ? shift.total : 0) + (entry.value ?? 0);
  if (!joins) shift.first = entry.startTime;
  shift.last = entry.startTime;
  view.layoutShift = Math.max(view.layoutShift ?? 0, shift.total);
}

const readers: Record<string, (input: { view: View; entry: PageEntry }) => void> = {
  paint: ({ view, entry }) => {
    if (view.navigation === 'first_load' && entry.name === 'first-contentful-paint') view.firstContentMs = whole(entry.startTime);
  },
  'largest-contentful-paint': ({ view, entry }) => {
    if (view.navigation === 'first_load') view.largestContentMs = whole(entry.startTime);
  },
  'layout-shift': addShift,
  // The slowest interaction. Browsers' own tools skip the worst few on pages with very many.
  event: ({ view, entry }) => {
    if (entry.interactionId) view.interactionDelayMs = Math.max(view.interactionDelayMs ?? 0, whole(entry.duration));
  },
};

/** Watches every entry type this browser offers; `drain` reads what is still queued. */
function watchEntries({ environment, read }: { environment: PageEnvironment; read: (type: string, entry: PageEntry) => void }) {
  const Observer = environment.PerformanceObserver;
  const watched: Array<{ type: string; observer: PageObserver }> = [];
  for (const type of Object.keys(readers)) {
    if (!Observer?.supportedEntryTypes?.includes(type)) continue;
    settleTracker({ end: () => {
      const observer = new Observer(list => { for (const entry of list.getEntries()) read(type, entry); });
      observer.observe({ type, buffered: true, durationThreshold: 40 });
      watched.push({ type, observer });
    } });
  }
  return {
    has: (type: string) => watched.some(one => one.type === type),
    drain: () => { for (const { type, observer } of watched) for (const entry of observer.takeRecords()) read(type, entry); },
    stop: () => { for (const { observer } of watched) observer.disconnect(); },
  };
}

function paintSignal({ view, at, environment }: { view: View; at: number; environment: PageEnvironment }): PagePaintSignal {
  const { page, navigation, firstContentMs, largestContentMs, interactionDelayMs, layoutShift } = view;
  const loaded = navigation === 'first_load' ? environment.performance?.getEntriesByType('navigation')[0] : undefined;
  return {
    kind: 'page_paint', at, page, navigation, firstContentMs, largestContentMs, interactionDelayMs, layoutShift,
    firstByteMs: loaded?.responseStart === undefined ? null : whole(loaded.responseStart - loaded.startTime),
  };
}

/** `page` is a route pattern chosen by the host, never the raw address. */
export function createPagePaintRecorder(
  { signals, page }: { signals: { record(signal: PagePaintSignal): void }; page: string },
  { environment = globalThis as unknown as PageEnvironment, now = Date.now }: { environment?: PageEnvironment; now?: () => number } = {},
): PagePaintRecorder {
  let view: View | undefined;
  const entries = watchEntries({ environment, read: (type, entry) => { if (view) readers[type]!({ view, entry }); } });
  view = newView({ page, navigation: 'first_load', shifts: entries.has('layout-shift') });
  const send = (): void => settleTracker({ end: () => {
    if (!view || view.sent) return;
    entries.drain();
    view.sent = true;
    signals.record(paintSignal({ view, at: now(), environment }));
  } });
  const hidden = (): void => { if (environment.document?.visibilityState === 'hidden') send(); };
  // Capture listeners run before the port's own, so the figures are queued before it sends what it has.
  environment.addEventListener?.('pagehide', send, true);
  environment.addEventListener?.('visibilitychange', hidden, true);
  return {
    moved: ({ page: next }) => {
      send();
      view = newView({ page: next, navigation: 'in_app', shifts: entries.has('layout-shift') });
    },
    dispose: () => {
      environment.removeEventListener?.('pagehide', send, true);
      environment.removeEventListener?.('visibilitychange', hidden, true);
      entries.stop();
      view = undefined;
    },
  };
}
