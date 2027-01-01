import { useEffect, useRef, type RefObject } from "react";
import { agentHandle } from "@jini-ai/core/agent-handles";
export { resolveTabBarKeyTarget, resolveTabBarTabIndex, useTabBarKeyboard, type TabKeyOptions, type TabBarKeyboardHandlers } from '../../../../browser/useTabBarKeyboard.js';
import type { TabBarTab } from "./TabBar.js";

/**
 * @file TabBar's derived props and WAI-ARIA automatic-activation keyboard behavior.
 * Data and event logic live here; TabBar.tsx keeps the JSX render helpers. Arrow keys activate
 * immediately and move focus, while disabled tabs are skipped and non-tab controls keep their keys.
 */

/** The `TabBarButton` component's own `agentHandle()` spread, as a plain function rather than an
 *  inline ternary in its JSX — one more small piece pulled out of `TabBar.tsx` for the same
 *  complexity-gate reason that component's own doc comment gives.
 * @example tabHandleProps({ tab: { id: "a", label: "A", handle: "tab-a" } });
 */
export function tabHandleProps({ tab }: { tab: TabBarTab }, _optional: Record<string, never> = {}) {
  return tab.handle ? agentHandle({ handle: tab.handle }, { role: "button", label: tab.handleLabel ?? tab.label }) : {};
}

/**
 * Keeps the selected tab visible when the strip scrolls sideways — a host may turn the wrapping
 * row into one swipeable row on phones, and a deep link to a later tab (`?tab=…`) otherwise opens
 * with its own label cut off at the edge. Only the strip's own `scrollLeft` moves: `scrollIntoView`
 * would also scroll the page vertically to the strip, a jump on every tab change below the fold.
 * A strip that wraps (no horizontal overflow) is left alone. Re-checks once fonts are ready,
 * since web fonts can change tab widths after the initial measurement.
 *
 * @param input.activeId - The currently active tab's id; the strip re-checks when it changes.
 * @returns A ref for the tablist container.
 * @complexity O(n) per active-id change in the strip's tab count (one selector query).
 * @example const stripRef = useActiveTabInView({ activeId });
 */
export function useActiveTabInView({ activeId }: { activeId: string }, _optional: Record<string, never> = {}): RefObject<HTMLDivElement | null> {
  const stripRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    function scrollActiveTabIntoView() {
      const strip = stripRef.current;
      const tab = strip?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!strip || !tab || strip.scrollWidth <= strip.clientWidth) return;
      const stripBox = strip.getBoundingClientRect();
      const tabBox = tab.getBoundingClientRect();
      // A host's end padding (e.g. room for an edge fade) counts as off-screen.
      const visibleRight = stripBox.right - (parseFloat(getComputedStyle(strip).paddingRight) || 0);
      if (tabBox.left < stripBox.left) {
        strip.scrollLeft += tabBox.left - stripBox.left;
        return;
      }
      if (tabBox.right > visibleRight) strip.scrollLeft += tabBox.right - visibleRight;
    }
    scrollActiveTabIntoView();
    let cancelled = false;
    void document.fonts?.ready.then(() => { if (!cancelled) scrollActiveTabIntoView(); });
    return () => { cancelled = true; };
  }, [activeId]);
  return stripRef;
}
