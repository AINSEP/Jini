/** Separates a stretch of text from the formatting around it, so it can be styled on its own. */

// The server-side DOM has no Text.splitText.
function split(text: Text, at: number) {
  const tail = text.ownerDocument.createTextNode(text.data.slice(at));
  text.data = text.data.slice(0, at);
  text.after(tail);
  return tail;
}

export function isolateText({ text, from, to }: { text: Text; from: number; to: number }) {
  if (to < text.data.length) split(text, to);
  return from ? split(text, from) : text;
}

function clone(element: Element, children: Node[]) {
  const copy = element.cloneNode(false) as Element;
  copy.append(...children);
  return copy;
}

/** Splits every inline element between `node` and `block`, so each holds only the path to the node. */
function privatize(node: Node, block: Element) {
  let child: Node = node;
  while (child.parentNode && child.parentNode !== block) {
    const parent = child.parentNode as Element;
    const siblings = Array.from(parent.childNodes);
    const at = siblings.indexOf(child as ChildNode);
    if (at > 0) parent.before(clone(parent, siblings.slice(0, at)));
    if (at < siblings.length - 1) parent.after(clone(parent, siblings.slice(at + 1)));
    child = parent;
  }
  return child;
}

/**
 * Wraps a text node, with its own copy of the formatting around it, in a temporary span. Styles applied
 * inside the span reach only this text; call `unwrap` afterwards.
 */
export function wrapAlone(node: Text, block: Element) {
  const outer = privatize(node, block);
  const holder = block.ownerDocument.createElement('span');
  (outer as ChildNode).replaceWith(holder);
  holder.append(outer);
  return holder;
}

export function unwrap(element: Element) {
  element.replaceWith(...element.childNodes);
}
