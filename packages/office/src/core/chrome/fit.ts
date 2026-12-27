export type FitItem = { width: number; separator?: boolean };

/**
 * How many leading items of a one-row toolbar stay in the row. The rest move to "More tools".
 * Items leave from the right. A separator is never left last, where it would separate nothing.
 */
export function visibleCount(items: readonly FitItem[], available: number, moreWidth: number) {
  const total = items.reduce((sum, item) => sum + item.width, 0);
  if (total <= available) return items.length;
  let used = moreWidth;
  let count = 0;
  while (count < items.length && used + items[count]!.width <= available) used += items[count++]!.width;
  while (count > 0 && items[count - 1]!.separator) count -= 1;
  return count;
}
