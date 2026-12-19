import { currentRoutePath } from '../core/routing/rules.js';
import { hashRouteHref, installInternalLinkInterceptor, navigate, readHashRoute, subscribeToRoute } from './navigation.js';
import type { AdminShellNavigationPort } from '../core/ports/shell.js';

/**
 * Adapt the existing browser router to the shell's object-based navigation port.
 * @param args Required live browser location, history/event port and document port; the admin mount path is supplied on each port call.
 * @returns A query-preserving History API adapter. Construct only in a browser host.
 */
export function createAdminShellNavigation(args: { readonly location: Pick<Location, 'pathname' | 'search'>; readonly window: Pick<Window, 'location' | 'history' | 'dispatchEvent' | 'addEventListener' | 'removeEventListener'>; readonly document: Pick<Document, 'addEventListener' | 'removeEventListener'>; readonly mode?: 'path' | 'hash' }): AdminShellNavigationPort {
  const hashRouting = args.mode === 'hash';
  const readHash = () => readHashRoute(args.window.location.hash) ?? '/';
  return {
    ...(hashRouting ? { href: hashRouteHref } : {}),
    readRoute: ({ base }) => hashRouting ? readHash() : `${currentRoutePath({ pathname: args.location.pathname }, { base })}${args.location.search}`,
    subscribe: ({ onChange }) => {
      if (!hashRouting) return subscribeToRoute({ window: args.window, onChange });
      let lastRoute = readHash();
      return subscribeToRoute({ window: args.window, hashRouting, onChange: () => {
        const route = readHash();
        if (route === lastRoute) return;
        lastRoute = route;
        onChange();
      } });
    },
    navigate: ({ base, routePath }, options = {}) => navigate({ routePath, window: args.window }, { base, ...options, hashRouting }),
    installLinkInterceptor: ({ base }) => installInternalLinkInterceptor({ window: args.window, document: args.document }, { base, hashRouting }),
  };
}
