import { isNonArrayRecord } from "@jini-ai/core/records";

function pushDocItems({ items, stack }: { items: readonly unknown[]; stack: unknown[] }): void {
  for (let index = items.length - 1; index >= 0; index--) stack.push(items[index]);
}

/** Visit non-array nodes in document order without recursion; a true result stops the walk.
 * Arrays contribute their items, and records contribute only their content array.
 * @complexity O(n) in visited document nodes, including deeply nested imported bodies.
 */
export function visitDocNodes(
  { root, visit }: { root: unknown; visit: (node: unknown) => boolean | void },
  _optional: Record<string, never> = {},
): boolean {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      pushDocItems({ items: node, stack });
      continue;
    }
    if (visit(node)) return true;
    const candidate = { value: node };
    if (isNonArrayRecord(candidate) && Array.isArray(candidate.value.content)) stack.push(candidate.value.content);
  }
  return false;
}
