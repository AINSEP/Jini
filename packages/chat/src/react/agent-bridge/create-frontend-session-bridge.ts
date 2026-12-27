/**
 * @file The React entry's bridge factory: the framework-free bridge plus the native reload-proof
 * store. Browser globals live here because the extraction under `embed-widget/` must not read them.
 */
import {
  createFrontendSessionBridge as createBridge,
  type FrontendSessionBridge,
  type FrontendSessionBridgeArgs,
  type FrontendSessionBridgeOptions,
} from '../../embed-widget/browser/frontend-session-bridge.js';

/** Storage can be blocked by browser policy; in-document rebind still works without it. */
function browserReloadProof({ browser }: { browser: Window }): NonNullable<FrontendSessionBridgeArgs['reloadProof']> {
  return {
    take({ key }) {
      try {
        const navigation = browser.performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        const storage = browser.sessionStorage;
        const token = navigation?.type === 'reload' ? storage.getItem(key) : null;
        storage.removeItem(key);
        return token ?? undefined;
      } catch {
        return undefined;
      }
    },
    save({ key, token }) {
      try { browser.sessionStorage.setItem(key, token); } catch { /* In-document rebind still works. */ }
    },
    onLeave({ listener }) {
      browser.addEventListener('pagehide', listener);
      return () => browser.removeEventListener('pagehide', listener);
    },
  };
}

/**
 * Opens the surface's connection, keeping its bind proof across a reload by default.
 *
 * @param args - Where the daemon is; pass `reloadProof` to replace the native store.
 * @param options - What this page can serve.
 */
export function createFrontendSessionBridge(
  args: FrontendSessionBridgeArgs,
  options: FrontendSessionBridgeOptions = {},
): FrontendSessionBridge {
  const browser = globalThis.window;
  return createBridge({ ...(browser ? { reloadProof: browserReloadProof({ browser }) } : {}), ...args }, options);
}
