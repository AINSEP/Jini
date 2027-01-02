/**
 * @file `window`-bound navigation. DOM, but no React.
 *
 * Ported from the reference implementation's `lib/router.ts`. Separated from `core/routing` because that module must stay
 * universal — a Vue consumer, an SSR pass, or a test asserting route rules should not need a DOM.
 * Everything here genuinely touches `window`; everything that does not stayed in core.
 *
 * This is not a fourth architectural layer so much as an honest home for four functions. It
 * follows the `src/browser/` split `@jini-ai/ui` already uses.
 */

import { DEFAULT_ADMIN_BASE, adminHref, currentRoutePath, stripTrailingSlash } from '../core/routing/rules.js';

/** Fires on `navigate()`. `pushState` does not emit `popstate`, so subscribers need this too. */
export const NAVIGATION_EVENT = 'jini:admin-navigate';
export const BEFORE_LINK_NAVIGATION_EVENT = 'jini:admin-before-link-navigate';

/** What listeners of {@link BEFORE_LINK_NAVIGATION_EVENT} receive. */
export interface BeforeLinkNavigationEvent extends Event {
  /** The link changes only the query of the current route, such as a tab of the same screen. */
  readonly samePath?: boolean;
}

/** The `Event` constructor of an injected window, when it has one. */
type EventRealm = { readonly Event?: typeof Event };

/** A window only dispatches events of its own realm, so build them with its constructor. */
function windowEvent({ window, type }: { readonly window: EventRealm; readonly type: string }, init: EventInit = {}): Event {
  const WindowEvent = window.Event ?? Event;
  return new WindowEvent(type, init);
}

export function hashRouteHref({ routePath, base }: { readonly routePath: string; readonly base: string }): string {
  const mount = stripTrailingSlash({ pathname: base });
  return `${mount === '/' ? '' : mount}/#${adminHref({ routePath }, { base: '' })}`;
}

export function readHashRoute(hash: string): string | null {
  return hash.startsWith('#/') ? hash.slice(1).split('#', 1)[0]! : null;
}

/** The current route path, read from the address bar. */
export function readRoutePath(
  { window }: { readonly window: Pick<Window, 'location'> },
  { base = DEFAULT_ADMIN_BASE }: { readonly base?: string } = {},
): string {
  return currentRoutePath({ pathname: window.location.pathname }, { base });
}

/** How `url` relates to the current location; see the no-op guard in `navigate` for why `URL` is used. */
function compareToCurrent(
  { url, window }: { readonly url: string; readonly window: Pick<Window, 'location'> },
): { readonly samePath: boolean; readonly sameSearch: boolean; readonly isCurrent: boolean } {
  const target = new URL(url, window.location.href);
  const samePath =
    stripTrailingSlash({ pathname: target.pathname }) ===
    stripTrailingSlash({ pathname: window.location.pathname });
  const sameSearch = target.search === window.location.search;
  const isCurrent = samePath && sameSearch && target.hash === window.location.hash;
  return { samePath, sameSearch, isCurrent };
}

/** `false` when a listener cancelled the pending link navigation. */
function askBeforeLinkNavigation({ window, samePath }: { readonly window: Pick<Window, 'dispatchEvent'> & EventRealm; readonly samePath: boolean }): boolean {
  const event: BeforeLinkNavigationEvent = Object.assign(windowEvent({ window, type: BEFORE_LINK_NAVIGATION_EVENT }, { cancelable: true }), { samePath });
  return window.dispatchEvent(event);
}

/** Whether `routePath` is the route already shown, apart from its query. A hash route keeps its path in the fragment. */
function staysOnRoute({ routePath, window }: { readonly routePath: string; readonly window: Pick<Window, 'location'> }, { base, hashRouting }: { readonly base: string; readonly hashRouting?: boolean | undefined }): boolean {
  const current = hashRouting ? readHashRoute(window.location.hash) : readRoutePath({ window }, { base });
  const pathOf = (route: string) => stripTrailingSlash({ pathname: route.split(/[?#]/, 1)[0]! });
  return current !== null && pathOf(current) === pathOf(new URL(adminHref({ routePath }, { base: '' }), window.location.origin).pathname);
}

function needsLinkNavigationApproval({ options, samePath, sameSearch }: {
  readonly options: { readonly fromInternalLink?: boolean; readonly hashRouting?: boolean };
  readonly samePath: boolean;
  readonly sameSearch: boolean;
}): boolean {
  if (!options.fromInternalLink) return false;
  return options.hashRouting || !(samePath && sameSearch);
}

/**
 * Navigates without a page load.
 *
 * Takes a *route path*, not a URL — passing `/admin/settings` here would produce
 * `/admin/admin/settings`, which is exactly the class of mistake `adminHref` prevents.
 */
export function navigate(
  { routePath, window }: { readonly routePath: string; readonly window: Pick<Window, 'location' | 'history' | 'dispatchEvent'> & EventRealm },
  options: { readonly replace?: boolean; readonly base?: string; readonly fromInternalLink?: boolean; readonly hashRouting?: boolean } = {},
): void {
  const base = options.base ?? DEFAULT_ADMIN_BASE;
  const url = options.hashRouting ? hashRouteHref({ routePath, base }) : adminHref({ routePath }, { base });

  /*
   * Navigating to where you already are is a no-op, not a history entry. Without this, clicking
   * the already-active sidebar link five times pushes five identical entries and Back appears
   * stuck on the same screen.
   *
   * Both sides go through `URL` before comparing rather than string-matching. `pushState` stores a
   * *normalized* URL, so a path containing anything the browser percent-encodes (a space, any
   * non-ASCII character) comes back out of `location.pathname` in a different spelling than
   * `adminHref` produced — `/admin/collections/my recipe` vs `/admin/collections/my%20recipe`.
   * Comparing raw strings there silently fails to match and pushes the duplicate anyway, which is
   * the exact bug this guard exists to prevent.
   *
   * Trailing slash is normalized away because the matcher drops empty segments, so `/settings/`
   * and `/settings` are the same screen. Query and hash are compared in full: a
   * same-path/different-query navigation is a real one.
   */
  const { samePath, sameSearch, isCurrent } = compareToCurrent({ url, window });
  if (isCurrent) return;
  // Ask before changing history; the router does not know what makes an editor dirty.
  if (needsLinkNavigationApproval({ options, samePath, sameSearch }) && !askBeforeLinkNavigation({ window, samePath: staysOnRoute({ routePath, window }, { base, hashRouting: options.hashRouting }) })) return;

  if (options.replace) window.history.replaceState(window.history.state, '', url);
  else window.history.pushState(null, '', url);
  window.dispatchEvent(windowEvent({ window, type: NAVIGATION_EVENT }));
}

/**
 * Whether the browser should leave this click to us.
 *
 * Anything but an unmodified primary click is the browser's to handle: cmd/ctrl-click opens a
 * tab, shift-click a window, alt-click downloads.
 */
function isPlainPrimaryClick({ event }: { readonly event: MouseEvent }): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
}

/** The clicked `<a>` when it asks for an ordinary in-place navigation, else `null`. */
function findInPlaceAnchor({ event }: { readonly event: MouseEvent }): HTMLAnchorElement | null {
  const anchor = (event.target as Element | null)?.closest?.('a');
  if (!anchor || anchor.hasAttribute('download')) return null;
  // An explicit target (`_blank`, a frame name) is an explicit request not to navigate in place.
  const target = anchor.getAttribute('target');
  if (target && target !== '_self') return null;

  const href = anchor.getAttribute('href');
  if (!href) return null;
  return anchor;
}

/** The route path (with query and hash) `anchor` points at, or `null` when it leaves the same-origin `base`. */
function internalRoutePath({ anchor, window, base }: { readonly anchor: HTMLAnchorElement; readonly window: Pick<Window, 'location'>; readonly base: string }): string | null {
  // `anchor.href` is the resolved absolute form, which is what makes relative hrefs and
  // cross-origin links both fall out correctly.
  const url = new URL(anchor.href, window.location.href);
  if (url.origin !== window.location.origin) return null;
  if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return null;

  // `url.hash` is carried through: an in-page fragment (`/admin/settings#seo-defaults`) is not a
  // routing concern, but dropping it silently loses the anchor. It never reaches the matcher —
  // the route snapshot is path + query only — so preserving it cannot affect routing.
  return `${currentRoutePath({ pathname: url.pathname }, { base })}${url.search}${url.hash}`;
}

/**
 * Turns clicks on internal `<a href="/admin/...">` links into SPA navigations.
 *
 * A document-level listener rather than a `<Link>` component, and deliberately so: panel markup
 * should stay plain anchors, because they are real URLs that middle-click, cmd-click and "copy
 * link address" should all treat normally. Intercepting only the plain-left-click case preserves
 * every one of those behaviours for free, where a `<Link>` component would have to re-implement
 * them.
 *
 * @returns a teardown function.
 */
export function installInternalLinkInterceptor(
  { window, document }: { readonly window: Pick<Window, 'location' | 'history' | 'dispatchEvent'> & EventRealm; readonly document: Pick<Document, 'addEventListener' | 'removeEventListener'> },
  { base = DEFAULT_ADMIN_BASE, hashRouting = false }: { readonly base?: string; readonly hashRouting?: boolean } = {},
): () => void {
  const onClick = (event: MouseEvent) => {
    if (!isPlainPrimaryClick({ event })) return;
    const anchor = findInPlaceAnchor({ event });
    if (!anchor) return;
    const href = anchor.getAttribute('href')!;
    if (href.startsWith('#') && (!hashRouting || !href.startsWith('#/'))) return;
    const target = new URL(anchor.href, window.location.href);
    const routePath = hashRouting
      ? target.origin === window.location.origin && stripTrailingSlash({ pathname: target.pathname }) === stripTrailingSlash({ pathname: base })
        ? readHashRoute(target.hash) : null
      : internalRoutePath({ anchor, window, base });
    if (routePath === null) return;

    event.preventDefault();
    navigate({ window, routePath }, { base, fromInternalLink: true, hashRouting });
  };

  document.addEventListener('click', onClick);
  return () => document.removeEventListener('click', onClick);
}

/** Subscribes to route changes from both `popstate` and programmatic `navigate()`. */
export function subscribeToRoute(
  { window, onChange, hashRouting = false }: { readonly window: Pick<Window, 'addEventListener' | 'removeEventListener'>; readonly onChange: () => void; readonly hashRouting?: boolean },
): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(NAVIGATION_EVENT, onChange);
  if (hashRouting) window.addEventListener('hashchange', onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(NAVIGATION_EVENT, onChange);
    if (hashRouting) window.removeEventListener('hashchange', onChange);
  };
}
