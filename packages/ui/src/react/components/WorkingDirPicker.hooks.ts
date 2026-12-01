import { resolveRovingIndex } from '../../utils/roving-index.js';
import { useCallback, type KeyboardEvent as ReactKeyboardEvent } from 'react';

export const MENU_ITEM_SELECTOR = '[role="menuitem"]:not(:disabled)';
const RECENT_ITEM_SELECTOR = '[data-testid="working-dir-recent"]';
const RECENT_LIST_SELECTOR = '[data-testid="working-dir-recent-list"]';

/** Arrow/Home/End roving focus across the panel's enabled menu items; true when the key was handled. */
function handleMenuNavigationKey({ event }: { event: ReactKeyboardEvent<HTMLDivElement> }): boolean {
  const menuItems = [...event.currentTarget.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)];
  const currentIndex = menuItems.indexOf(document.activeElement as HTMLElement);
  const nextIndex = resolveRovingIndex({ key: event.key, currentIndex, count: menuItems.length });
  if (nextIndex === null) return false;
  event.preventDefault();
  menuItems[nextIndex]?.focus();
  return true;
}

/** ArrowRight on "Recent folders" opens its flyout; ArrowLeft inside the flyout closes it again. */
function handleRecentFlyoutKey({ event, showRecent, hideRecent }: {
  event: ReactKeyboardEvent<HTMLDivElement>; showRecent: () => void; hideRecent: () => void;
}): void {
  const panel = event.currentTarget;
  if (event.key === 'ArrowRight' && event.target === panel.querySelector(RECENT_ITEM_SELECTOR)) {
    event.preventDefault();
    showRecent();
    window.setTimeout(() => {
      panel.querySelector<HTMLElement>(`${RECENT_LIST_SELECTOR} [role="menuitem"]`)?.focus();
    }, 0);
    return;
  }
  if (
    event.key === 'ArrowLeft'
    && event.target instanceof HTMLElement
    && event.target.closest(RECENT_LIST_SELECTOR)
  ) {
    event.preventDefault();
    hideRecent();
    panel.querySelector<HTMLElement>(RECENT_ITEM_SELECTOR)?.focus();
  }
}

/** Apply menu roving and recent-folder flyout navigation in their original order. */
export function useWorkingDirPanelNavigation({ showRecent, hideRecent }: { showRecent: () => void; hideRecent: () => void }, _options = {}) {
  return useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (handleMenuNavigationKey({ event })) return;
    handleRecentFlyoutKey({ event, showRecent, hideRecent });
  }, [hideRecent, showRecent]);
}
