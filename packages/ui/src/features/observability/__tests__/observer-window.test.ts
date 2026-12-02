import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveObserverWindow } from '../observer-window.js';

/** A second, real window realm: a jsdom iframe's own `contentWindow`. */
function frameWindow(): { win: Window & typeof globalThis; remove: () => void } {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  return { win: frame.contentWindow as Window & typeof globalThis, remove: () => frame.remove() };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('resolveObserverWindow', () => {
  it('prefers the injected window, else the global window, else nothing (SSR)', () => {
    const { win, remove } = frameWindow();
    expect(resolveObserverWindow({ target: win })).toBe(win);
    expect(resolveObserverWindow({})).toBe(window);
    vi.stubGlobal('window', undefined);
    expect(resolveObserverWindow({})).toBeUndefined();
    vi.unstubAllGlobals();
    remove();
  });
});

describe('install state is owned per window', () => {
  it('resource errors: a second window installs independently and checks elements against its own realm', async () => {
    vi.resetModules();
    const { installResourceErrorObserver } = await import('../resource-error.js');
    const { win, remove } = frameWindow();
    const globalReporter = vi.fn();
    const frameReporter = vi.fn();
    const teardownGlobal = installResourceErrorObserver({ reporter: globalReporter });
    const teardownFrame = installResourceErrorObserver({ reporter: frameReporter, target: win });
    // A repeat install on the same window is still idempotent.
    installResourceErrorObserver({ reporter: frameReporter, target: win });

    const img = win.document.createElement('img');
    img.setAttribute('src', 'https://cdn.test/frame.png');
    const event = new win.Event('error');
    Object.defineProperty(event, 'target', { value: img });
    win.dispatchEvent(event);

    expect(frameReporter.mock.calls).toEqual([['client_resource_error', expect.objectContaining({
      tag: 'img', url: 'https://cdn.test/frame.png',
    })]]);
    expect(globalReporter).not.toHaveBeenCalled();
    teardownFrame();
    teardownGlobal();
    remove();
  });

  it('visibility: an injected window reports its own pagehide session summary', async () => {
    vi.resetModules();
    const { installVisibilityObserver } = await import('../visibility.js');
    const { win, remove } = frameWindow();
    const reporter = vi.fn();
    const teardownGlobal = installVisibilityObserver();
    const teardownFrame = installVisibilityObserver({ reporter, target: win });

    win.dispatchEvent(new win.Event('pagehide'));
    window.dispatchEvent(new Event('pagehide'));

    expect(reporter).toHaveBeenCalledTimes(1);
    expect(reporter).toHaveBeenCalledWith('client_session_summary', expect.objectContaining({
      page_lifetime_ms: expect.any(Number), foreground_ms: expect.any(Number),
    }));
    teardownFrame();
    teardownGlobal();
    remove();
  });

  it('boot timing: a captured global page load does not suppress an injected window', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.resetModules();
    const { installBootTimingObserver } = await import('../boot-timing.js');
    const { win, remove } = frameWindow();
    const frameReporter = vi.fn();
    installBootTimingObserver();
    Object.defineProperty(win.document, 'readyState', { value: 'complete', configurable: true });
    // The frame's own clock is read, not the global one.
    const navigation = { startTime: 0, domInteractive: 12, domContentLoadedEventStart: 20, domComplete: 30, loadEventStart: 31 };
    Object.defineProperty(win, 'performance', { value: { getEntriesByType: () => [navigation] }, configurable: true });
    installBootTimingObserver({ reporter: frameReporter, target: win });
    // The same window installs at most once.
    installBootTimingObserver({ reporter: frameReporter, target: win });
    await vi.advanceTimersByTimeAsync(50);

    expect(frameReporter).toHaveBeenCalledTimes(1);
    expect(frameReporter).toHaveBeenCalledWith('client_boot_timing', expect.objectContaining({
      dom_interactive_ms: 12, load_event_ms: 31, visibility_state: win.document.visibilityState,
    }));
    remove();
  });

  it('long tasks: each realm owns its own PerformanceObserver', async () => {
    const created: Array<{ realm: string; disconnected: boolean }> = [];
    function fakeObserverFor(realm: string) {
      return class {
        static supportedEntryTypes = ['longtask'];
        record = { realm, disconnected: false };
        constructor(_callback: unknown) { created.push(this.record); }
        observe(): void { /* accepted */ }
        disconnect(): void { this.record.disconnected = true; }
      };
    }
    vi.stubGlobal('PerformanceObserver', fakeObserverFor('global'));
    vi.resetModules();
    const { installLongTaskObserver } = await import('../long-task.js');
    const target = { PerformanceObserver: fakeObserverFor('frame') } as unknown as Window;

    const teardownGlobal = installLongTaskObserver();
    const teardownFrame = installLongTaskObserver({ target });
    installLongTaskObserver({ target })();

    expect(created.map((entry) => entry.realm)).toEqual(['global', 'frame']);
    expect(created[0]!.disconnected).toBe(false);
    expect(created[1]!.disconnected).toBe(true);
    teardownFrame();
    teardownGlobal();
    expect(created[0]!.disconnected).toBe(true);
  });
});
