import type { DefaultTreeAdapterMap } from "parse5";
type Node = DefaultTreeAdapterMap["childNode"];
type Element = DefaultTreeAdapterMap["element"];

/** Document order preserves field discovery; inert template contents never supply controls.
 * @complexity O(nodes), with an explicit stack instead of recursion. */
export function elements({ nodes }: { nodes: readonly Node[] }, { includeTemplates = false } = {}): Element[] {
  const found: Element[] = [];
  const stack = [...nodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (!("tagName" in node)) continue;
    found.push(node);
    // Templates are inert and do not contribute successful controls.
    if (node.tagName === "template") {
      if (includeTemplates && "content" in node) {
        const { content } = node as DefaultTreeAdapterMap["template"];
        stack.push(...[...content.childNodes].reverse());
      }
      continue;
    }
    stack.push(...[...node.childNodes].reverse());
  }
  return found;
}

/** Read authored attributes without importing the HTML document editing service. */
export function attribute({ node, name }: { node: Element; name: string }): string | undefined {
  return node.attrs.find(item => item.name === name)?.value;
}
