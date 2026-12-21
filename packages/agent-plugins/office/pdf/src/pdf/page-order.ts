/** The page order after moving `page` by `delta` places, or undefined when it would leave the document. */
export function movedOrder({ count, page, delta }: { count: number; page: number; delta: number }) {
  const target = page + delta;
  if (page < 1 || page > count || target < 1 || target > count) return undefined;
  const order = Array.from({ length: count }, (_, index) => index + 1);
  order.splice(page - 1, 1);
  order.splice(target - 1, 0, page);
  return order;
}
