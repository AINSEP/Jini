/**
 * @module useChatPaneNewTabLinks
 *
 * A link inside the chat pane to ANOTHER website opens in a new tab, so following it never navigates
 * the tab the conversation lives in. A link to the owner's own site or admin is left alone (owner
 * decision 2026-11-21, reversing 2026-10-08's "every link"): its text navigates the current tab — the
 * admin's own link handler turns an admin path into an in-app navigation, so the chat dock stays —
 * and the small icon `MarkdownLink` draws after it opens the new tab instead. One capture-phase click
 * guard on the pane's root covers every link source at once — markdown in messages, tool cards,
 * host-registered ext-event cards, A2UI surfaces, the header slot — instead of each renderer setting
 * `target` on its own anchors and the next new card forgetting to.
 *
 * The guard is attached twice over the same root. React's `onClickCapture` follows the component
 * tree; a native capture listener follows the page, so it also covers content that sits inside the
 * pane but is rendered through a portal from outside it (the admin dock's kept header). A click both
 * see opens once: the second finds the default already prevented.
 *
 * Capture phase, then `preventDefault()`: the guard runs before any anchor's own `onClick`, so a
 * router `<Link>` (React Router, TanStack Router — both skip their in-app navigation once
 * `defaultPrevented` is set) does not ALSO navigate the chat's tab after the new tab opens.
 *
 * Left to the browser: the owner's own links (see `isOwnLinkHref`), modified or non-primary clicks
 * (the browser already opens those however the user asked), anchors that already say
 * `target="_blank"`, `#` same-document anchors, `download` links, `role="button"` anchors (an action,
 * not a link), and any scheme other than http(s) — `mailto:`/`tel:` hand off to another app without
 * navigating the tab anyway.
 *
 * MCP-UI Views render inside a sandboxed iframe, out of this guard's reach; their proxy page
 * forwards link clicks as `ui/open-link` (`@jini-ai/ui/mcp-ui`'s sandbox proxy) instead.
 */
import { useCallback, useEffect } from 'react';
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react';
import { currentOrigin, isOwnLinkHref } from '../../../components/own-link.js';

const NEW_TAB_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/** Opens `url` in a new tab with no opener or referrer — `rel="noopener noreferrer"` for `window.open`. */
function openInNewTabDefault(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Whether the click is a plain primary click nobody has handled yet: modified or non-primary
 * clicks are left to the browser, which already opens those however the user asked.
 *
 * @param input.event - The native click.
 * @returns `true` when the guard may take the click over.
 */
function isPlainPrimaryClick({ event }: { event: MouseEvent }): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
}

/**
 * Whether an anchor is an ordinary in-tab link to ANOTHER website that the guard should redirect to
 * a new tab — not the owner's own site or admin, one already opening elsewhere, a download, an
 * action styled as a link, or a `#` same-document jump.
 *
 * @param input.link - An anchor matched by `a[href]`, so its `href` attribute is present.
 * @param input.origin - The origin that counts as the owner's own.
 * @returns `true` when following the link would navigate the chat's own tab away to another website.
 */
function isInTabOtherWebsiteLink({ link, origin }: { link: HTMLAnchorElement; origin: string }): boolean {
  if (link.target === '_blank' || link.hasAttribute('download') || link.getAttribute('role') === 'button') return false;
  if (link.getAttribute('href')!.startsWith('#')) return false;
  if (!NEW_TAB_PROTOCOLS.has(link.protocol)) return false;
  return !isOwnLinkHref({ href: link.href, origin });
}

/**
 * Decides whether a click inside the pane should open a link in a new tab.
 *
 * @param input.event - The click, native (React's `nativeEvent` or a DOM listener's own).
 * @param input.root - The pane root; an anchor outside it (one wrapping the whole pane) is ignored.
 * @param options.origin - The origin that counts as the owner's own; defaults to the page's own.
 * @returns The anchor's resolved absolute URL to open, or `null` to leave the click to the browser.
 * @complexity O(d) for `closest` over the target's ancestor depth d.
 */
export function newTabLinkHref(
  { event, root }: { event: MouseEvent; root: Element },
  { origin = currentOrigin() }: { origin?: string } = {},
): string | null {
  const target = event.target;
  if (!isPlainPrimaryClick({ event }) || !(target instanceof Element)) return null;
  const link = target.closest('a[href]');
  if (!(link instanceof HTMLAnchorElement) || !root.contains(link)) return null;
  return isInTabOtherWebsiteLink({ link, origin }) ? link.href : null;
}

/**
 * The pane root's `onClickCapture` handler: opens qualifying link clicks in a new tab and cancels
 * the in-tab navigation. See this module's doc for what qualifies.
 *
 * @param input.rootRef - The pane root. When given, the guard also listens on that element natively.
 * @param options.openInNewTab - Opener port; defaults to `window.open(url, '_blank', 'noopener,noreferrer')`.
 * @returns A stable click-capture handler.
 */
export function useChatPaneNewTabLinks(
  { rootRef }: { rootRef?: RefObject<HTMLElement | null> } = {},
  { openInNewTab = openInNewTabDefault }: { openInNewTab?: (url: string) => void } = {},
): (event: ReactMouseEvent<HTMLElement>) => void {
  const guard = useCallback(
    (event: MouseEvent, root: Element) => {
      const href = newTabLinkHref({ event, root });
      if (href === null) return;
      event.preventDefault();
      openInNewTab(href);
    },
    [openInNewTab],
  );
  useEffect(() => {
    const root = rootRef?.current;
    if (!root) return undefined;
    const listener = (event: MouseEvent) => guard(event, root);
    root.addEventListener('click', listener, true);
    return () => root.removeEventListener('click', listener, true);
  }, [rootRef, guard]);
  return useCallback((event: ReactMouseEvent<HTMLElement>) => guard(event.nativeEvent, event.currentTarget), [guard]);
}
