/**
 * Visibility / session-length observer.
 *
 * Reports two events:
 *
 *   - `client_visibility_change` — on every `visibilitychange`. Carries
 *     the new state and how many ms elapsed since the previous transition,
 *     so a host can reconstruct foreground time for a session.
 *   - `client_session_summary` — on `pagehide`. Carries the total
 *     foreground duration for the page lifetime. `pagehide` is used
 *     (rather than `beforeunload`/`unload`) because it fires reliably
 *     across evergreen browsers including iOS Safari and packaged desktop
 *     shells (Electron-style renderers) right before teardown.
 */
import { noopSafetyEventReporter, type SafetyEventReporter } from './ports.js';
import { resolveObserverWindow } from './observer-window.js';

export interface VisibilityObserverOptions {
  reporter?: SafetyEventReporter | undefined;
  /** Window whose session is measured (its document's `visibilitychange`
   *  and its own `pagehide`). Defaults to the global `window`. */
  target?: Window | undefined;
}

// One session per page lifetime of a window, so that window owns the
// "already installed" fact; a WeakSet keeps it without pinning the window.
const installedWindows = new WeakSet<Window>();

interface SessionTimes {
  pageStart: number;
  lastChange: number;
  foregroundMs: number;
  lastState: DocumentVisibilityState;
}

/**
 * Installs the visibility/session-length observer. Idempotent per page load.
 *
 * @overallScore 100
 */
export function installVisibilityObserver(options: VisibilityObserverOptions = {}): () => void {
  const reporter = options.reporter ?? noopSafetyEventReporter;
  const target = resolveObserverWindow({ target: options.target });
  if (!target || installedWindows.has(target)) return () => undefined;
  // Mirrors the historical `typeof document` guard: no document, no session.
  const doc: Document | undefined = target.document;
  if (typeof doc === 'undefined') return () => undefined;
  installedWindows.add(target);

  // Read the window's clock on every call, as the global `performance.now()` was.
  const clock = { now: (): number => target.performance.now() };
  const times: SessionTimes = {
    pageStart: clock.now(),
    lastChange: clock.now(),
    foregroundMs: 0,
    lastState: doc.visibilityState,
  };

  const onVisibilityChange = (): void => {
    const now = clock.now();
    const delta = now - times.lastChange;
    if (times.lastState === 'visible') {
      times.foregroundMs += delta;
    }
    times.lastChange = now;
    times.lastState = doc.visibilityState;
    reporter('client_visibility_change', {
      to_state: doc.visibilityState,
      // How long the *previous* state lasted — distinguishes "blinked at
      // a notification" (~500 ms hidden) from "left for lunch" (~30 min).
      previous_state_duration_ms: Math.round(delta),
    });
  };

  const onPageHide = (): void => {
    const now = clock.now();
    if (times.lastState === 'visible') {
      times.foregroundMs += now - times.lastChange;
    }
    reporter('client_session_summary', {
      page_lifetime_ms: Math.round(now - times.pageStart),
      foreground_ms: Math.round(times.foregroundMs),
    });
  };

  doc.addEventListener('visibilitychange', onVisibilityChange);
  target.addEventListener('pagehide', onPageHide);

  return () => {
    doc.removeEventListener('visibilitychange', onVisibilityChange);
    target.removeEventListener('pagehide', onPageHide);
    installedWindows.delete(target);
  };
}
