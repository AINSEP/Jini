/** @file How many columns a table puts away so that it stops scrolling sideways. Measured, not
 * guessed from a width: it depends on the host's font and on the words in the cells. */
import { useEffect, useLayoutEffect, useState } from 'react';

/** `box` goes on the element that scrolls; `level` is the highest `dropOrder` to put away. */
export function useFit(levels: number): { box: (element: HTMLElement | null) => void; level: number } {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [fit, setFit] = useState({ width: 0, level: 0 });
  useLayoutEffect(() => {
    if (element !== null && fit.level < levels && element.scrollWidth > element.clientWidth) setFit({ ...fit, level: fit.level + 1 });
  });
  useEffect(() => {
    if (element === null || typeof ResizeObserver === 'undefined') return undefined;
    // A new width starts over, so a wider place gets its columns back. `offsetWidth` leaves out
    // whether a scrollbar shows, which the columns themselves can change.
    const observer = new ResizeObserver(() => setFit(now => (now.width === element.offsetWidth ? now : { width: element.offsetWidth, level: 0 })));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { box: setElement, level: fit.level };
}
