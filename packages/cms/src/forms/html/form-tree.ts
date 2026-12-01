import type { DefaultTreeAdapterMap } from "parse5";
type Node = DefaultTreeAdapterMap["childNode"];
type Element = DefaultTreeAdapterMap["element"];

/** Document order preserves field discovery; inert template contents never supply controls.
 * @complexity O(nodes), with an explicit stack instead of recursion. */
export function elements({ nodes }: { nodes: readonly Node[] }): Element[] {
  const found: Element[] = [];
  const stack = [...nodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (!("tagName" in node)) continue;
    found.push(node);
    // Templates are inert and do not contribute successful controls.
    if (node.tagName !== "template") stack.push(...[...node.childNodes].reverse());
  }
  return found;
}
