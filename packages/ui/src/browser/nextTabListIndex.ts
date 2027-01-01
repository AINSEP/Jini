/** Resolve horizontal tab navigation without touching focus or activation.
 * @complexity O(1) time and space.
 */
export function nextTabListIndex(
  { key, index, count }: { key: string; index: number; count: number },
  _optional: Record<string, never> = {},
): number | undefined {
  switch (key) {
    case 'ArrowLeft': return (index + count - 1) % count;
    case 'ArrowRight': return (index + 1) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return undefined;
  }
}
