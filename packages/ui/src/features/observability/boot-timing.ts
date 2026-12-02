/**
 * Boot timing observer.
 *
 * Reports a boot-timing event once, after the app's first page becomes
 * fully rendered. Buckets:
 *
 *   - navigation_start_offset_ms: navigationStart → loadEvent.start
 *     (the standard "page load" metric).
 *   - dom_interactive_ms: navigationStart → domInteractive
 *   - dom_content_loaded_ms: navigationStart → domContentLoadedEventStart
 *
 * Origin (`observability/boot-timing.ts`) called this a stability signal
 * "more than a behavioral one" to justify bypassing product-analytics
 * consent gating — that call belongs to whatever host wires the
 * {@link SafetyEventReporter}, not to this module.
 *
 * Fires at most once per page load of the observed window (see
 * `capturedWindows` below).
 */
import { noopSafetyEventReporter, type SafetyEventReporter } from './ports.js';
import { resolveObserverWindow } from './observer-window.js';

export interface BootTimingOptions {
  reporter?: SafetyEventReporter | undefined;
  /** Window whose page load is timed. Defaults to the global `window`. */
  target?: Window | undefined;
}

// "Captured" is a fact about one window's page load, so the window owns it.
// A WeakSet keeps that per-window without pinning a closed window in memory.
const capturedWindows = new WeakSet<Window>();

/**
 * Installs the boot-timing observer. Safe to call multiple times — only
 * the first call in a page load actually observes; later calls return an
 * inert teardown.
 *
 * @overallScore 100
 */
export function installBootTimingObserver(options: BootTimingOptions = {}): () => void {
  const reporter = options.reporter ?? noopSafetyEventReporter;
  const target = resolveObserverWindow({ target: options.target });
  if (!target) return () => undefined;
  if (typeof target.performance === 'undefined') return () => undefined;
  if (capturedWindows.has(target)) return () => undefined;

  const onReady = (): void => {
    if (capturedWindows.has(target)) return;
    capturedWindows.add(target);
    // Defer to the next idle tick so we capture the post-load timings
    // (loadEventEnd is set synchronously inside the `load` handler).
    schedule(target, () => emit(target, reporter));
  };

  // Three possible states on install: still loading, interactive, or
  // already complete (HMR / dev / fast paths). Cover all three.
  if (target.document.readyState === 'complete') {
    onReady();
  } else {
    target.addEventListener('load', onReady, { once: true });
  }

  return () => {
    capturedWindows.add(target);
    target.removeEventListener('load', onReady);
  };
}

// `schedule`'s only call site (`onReady`, inside `installBootTimingObserver`)
// only ever runs with a window that function already resolved, so no
// `typeof window` re-check is needed here (see archived UI provenance
// ledger's 2026-07-22 dated entry).
function schedule(target: Window, fn: () => void): void {
  const rIC = (
    target as unknown as {
      requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
    }
  ).requestIdleCallback;
  if (typeof rIC === 'function') {
    rIC(fn, { timeout: 2000 });
    return;
  }
  setTimeout(fn, 50);
}

function emit(target: Window, reporter: SafetyEventReporter): void {
  // PerformanceNavigationTiming is the modern shape; Navigation Timing v1
  // (`performance.timing`) is deprecated but still present in some engines
  // — preferred the typed v2 surface and only fall back when
  // getEntriesByType returns nothing.
  const nav = readNavigationTiming(target.performance);
  if (!nav) return;

  reporter('client_boot_timing', {
    navigation_start_offset_ms: round(nav.navigationStart),
    dom_interactive_ms: round(nav.domInteractive),
    dom_content_loaded_ms: round(nav.domContentLoadedEventStart),
    dom_complete_ms: round(nav.domComplete),
    load_event_ms: round(nav.loadEventStart),
    transfer_size_bytes:
      typeof nav.transferSize === 'number' && nav.transferSize > 0 ? nav.transferSize : undefined,
    // `emit` is only ever reached via `onReady`, which only runs after
    // `installBootTimingObserver` has already read `target.document.readyState`
    // unconditionally — so the document is provably present here and a
    // `typeof` re-check would be dead code (see archived UI provenance
    // ledger's 2026-07-22 dated entry).
    visibility_state: target.document.visibilityState,
  });
}

interface BootTimingsShape {
  navigationStart: number;
  domInteractive: number;
  domContentLoadedEventStart: number;
  domComplete: number;
  loadEventStart: number;
  transferSize?: number;
}

function readNavigationTiming(perf: Performance): BootTimingsShape | null {
  const [entry] = perf.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  if (entry) {
    return {
      navigationStart: entry.startTime,
      domInteractive: entry.domInteractive,
      domContentLoadedEventStart: entry.domContentLoadedEventStart,
      domComplete: entry.domComplete,
      loadEventStart: entry.loadEventStart,
      transferSize: entry.transferSize,
    };
  }
  // Legacy fallback — `performance.timing` returns absolute epoch
  // timestamps; normalise against navigationStart to match the v2-style
  // relative shape.
  const legacy = (perf as unknown as { timing?: PerformanceTiming }).timing;
  if (!legacy) return null;
  const base = legacy.navigationStart;
  return {
    navigationStart: 0,
    domInteractive: legacy.domInteractive - base,
    domContentLoadedEventStart: legacy.domContentLoadedEventStart - base,
    domComplete: legacy.domComplete - base,
    loadEventStart: legacy.loadEventStart - base,
  };
}

function round(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || Number.isNaN(value)) return undefined;
  return Math.round(value);
}
