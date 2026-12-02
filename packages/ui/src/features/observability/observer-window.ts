/**
 * Resolves the window an observer attaches its listeners to.
 *
 * Each observer's "install once per page load" guard belongs to the window
 * whose events it listens to, not to the module: an injected window (an
 * iframe's `contentWindow`, a popup, a test realm) gets its own install, and
 * the default is the global `window`, which keeps the historical single-page
 * behaviour. Returns `undefined` under SSR, where there is nothing to observe.
 */
export function resolveObserverWindow(
  { target }: { target?: Window | undefined },
  _optional: Record<string, never> = {},
): Window | undefined {
  if (target) return target;
  return typeof window === 'undefined' ? undefined : window;
}
