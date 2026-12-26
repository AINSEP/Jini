import { useEffect } from "react";
import { useFabPosition as usePosition } from "../../../react/kit.js";
export type { FabPositionResult } from "../../../react/kit.js";
/** Must match the FAB CSS; Jini owns fractional persistence and pointer state. */
export const FAB_EDGE_MARGIN = 20;
const FAB_SIZE_PX = 56;
/** Set on the document root while a `reserveSpace` FAB is mounted. */
export const FAB_RESERVE_VARIABLE = "--jini-chat-fab-reserve";
/**
 * `storageKey` is required and host-supplied: it names the `localStorage` entry that already holds
 * every operator's saved FAB position, so the host keeps passing its existing key unchanged.
 */
export function useFabPosition(options: { dockOpen: boolean; avoidBottomPx: number; avoidRightPx?: number; avoidLeftPx?: number | undefined; storageKey: string }) {
 return usePosition({ ...options,
  storage: { getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) },
  viewport: window, pointerEvents: document, edgeMargin: FAB_EDGE_MARGIN, sizePx: FAB_SIZE_PX, dragThresholdPx: 5,
 }, {});
}

/**
 * Publishes the height of the FAB's default corner as {@link FAB_RESERVE_VARIABLE}, for the page to
 * use as bottom padding. It does not follow a dragged FAB: the operator chose what that one covers.
 */
export function useFabPageReserve({ enabled }: { enabled: boolean }, _options: Record<string, never> = {}): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const { style } = document.documentElement;
    style.setProperty(FAB_RESERVE_VARIABLE, `${FAB_SIZE_PX + FAB_EDGE_MARGIN * 2}px`);
    return () => { style.removeProperty(FAB_RESERVE_VARIABLE); };
  }, [enabled]);
}
