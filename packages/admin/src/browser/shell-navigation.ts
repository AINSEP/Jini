import { currentRoutePath } from '../core/routing/rules.js';
import { hashRouteHref, installInternalLinkInterceptor, navigate, NAVIGATION_EVENT, readHashRoute, subscribeToRoute } from './navigation.js';
import type { AdminShellNavigationPort } from '../core/ports/shell.js';

function subscribeToHashRoute({ window, readHash, onChange }: { readonly window: Pick<Window, 'addEventListener' | 'removeEventListener'>; readonly readHash: () => string; readonly onChange: () => void }): () => void {
  let lastRoute = readHash();
  const notify = () => { lastRoute = readHash(); onChange(); };
  // One Back/Forward fires popstate and hashchange, so only a changed route is forwarded. navigate()
  // fires once per real change and always is: a silent replaceState can leave lastRoute stale.
  const onBrowserMove = () => { if (readHash() !== lastRoute) notify(); };
  window.addEventListener('popstate', onBrowserMove);
  window.addEventListener('hashchange', onBrowserMove);
  window.addEventListener(NAVIGATION_EVENT, notify);
  return () => {
    window.removeEventListener('popstate', onBrowserMove);
    window.removeEventListener('hashchange', onBrowserMove);
    window.removeEventListener(NAVIGATION_EVENT, notify);
  };
}

/**
 * Adapt the existing browser router to the shell's object-based navigation port.
 * @param args Required live browser location, history/event port and document port; the admin mount path is supplied on each port call.
 * @returns A query-preserving History API adapter. Construct only in a browser host.
 */
export function createAdminShellNavigation(args: { readonly location: Pick<Location, 'pathname' | 'search'>; readonly window: Pick<Window, 'location' | 'history' | 'dispatchEvent' | 'addEventListener' | 'removeEventListener'> & { readonly Event?: typeof Event }; readonly document: Pick<Document, 'addEventListener' | 'removeEventListener'>; readonly mode?: 'path' | 'hash' }): AdminShellNavigationPort {
  const hashRouting = args.mode === 'hash';
  const readHash = () => readHashRoute(args.window.location.hash) ?? '/';
  return {
    ...(hashRouting ? { href: hashRouteHref } : {}),
    readRoute: ({ base }) => hashRouting ? readHash() : `${currentRoutePath({ pathname: args.location.pathname }, { base })}${args.location.search}`,
    subscribe: ({ onChange }) => {
      if (!hashRouting) return subscribeToRoute({ window: args.window, onChange });
      return subscribeToHashRoute({ window: args.window, readHash, onChange });
    },
    navigate: ({ base, routePath }, options = {}) => navigate({ routePath, window: args.window }, { base, ...options, hashRouting }),
    installLinkInterceptor: ({ base }) => installInternalLinkInterceptor({ window: args.window, document: args.document }, { base, hashRouting }),
  };
}
