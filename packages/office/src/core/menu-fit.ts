/** @file Keeps an open menu inside the part of the window where it can be seen. */

/** How far to move a panel spanning `left`..`right` so it stays `gap` inside `min`..`max`. */
export function menuShift({ left, right, min, max, gap = 8 }: { left: number; right: number; min: number; max: number; gap?: number }) {
  // The left edge wins when the panel is wider than the box, so its labels stay readable.
  return Math.max(min + gap - left, Math.min(0, max - gap - right));
}

/** The ancestors that cut off what reaches past their sides. */
function clippers(element: Element): Element[] {
  const { documentElement, defaultView } = element.ownerDocument;
  const found: Element[] = [];
  for (let node = element.parentElement; node && node !== documentElement; node = node.parentElement) {
    // An inline element has no client width and cuts nothing off.
    if (node.clientWidth && !['', 'visible'].includes(defaultView!.getComputedStyle(node).overflowX)) found.push(node);
  }
  return found;
}

/** The left and right limits for `element`: the window without its scrollbar, narrowed to the inside
 * of every ancestor that cuts it off. */
export function visibleBox(element: Element): { min: number; max: number } {
  let min = 0;
  // A window with no width has not been laid out, so it limits nothing.
  let max = element.ownerDocument.documentElement.clientWidth || Number.POSITIVE_INFINITY;
  for (const node of clippers(element)) {
    // `clientLeft` and `clientWidth` leave out the borders and the scrollbar.
    const left = node.getBoundingClientRect().left + node.clientLeft;
    min = Math.max(min, left);
    max = Math.min(max, left + node.clientWidth);
  }
  return { min, max };
}

/** Runs `place` again when a box that limits `element`, or one of `others`, changes size.
 * Returns the cleanup. Where the browser cannot watch sizes it does nothing. */
export function watchVisibleBox(element: Element, place: () => void, others: readonly Element[] = []): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const observer = new ResizeObserver(() => place());
  for (const node of new Set([...clippers(element), ...others])) observer.observe(node);
  return () => observer.disconnect();
}
