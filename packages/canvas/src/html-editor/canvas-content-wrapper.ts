import type { CanvasContentWrapperNode } from './canvas-style.js';

/**
 * @file Wraps the canvas document's existing body content in a host-supplied ancestor DOM chain
 * (`CanvasStyling.contentWrapper`) — e.g. `<main><article class="post-detail wrap"></article></main>`
 * — so a document edited in the canvas is centered/padded/backgrounded the way its real template
 * wraps it, instead of rendering full-bleed against the bare canvas body.
 *
 * Runs after source-plan parsing, against `editor.Canvas.getBody()`. Export serializes the
 * component model, so canvas-only ancestors never become saved components. Inserting them in the
 * initial `components` string instead would make every save nest another editable wrapper.
 *
 * Existing content nodes are MOVED (native DOM re-parenting via `appendChild` on an already-attached
 * node), never cloned or rebuilt — the same `Node` objects GrapesJS's component views hold `.el`
 * references to keep their identity, so nothing already-initialized loses its live binding.
 */

/** Marks the outermost wrapper element this module inserts, so a second call (defensive — the
 *  caller's `load` handler should fire once per mount, but re-entrancy here would otherwise nest a
 *  second copy around the first) detects the existing wrapper and no-ops instead of double-wrapping. */
const WRAPPER_ROOT_MARKER = 'data-jini-canvas-wrapper-root';

/**
 * Builds one chain level's element and applies its attributes verbatim via `setAttribute` — plain
 * HTML attribute names/values from the host's own template markup (`class`, `data-reveal`, …), not
 * React props, so `setAttribute` is the correct primitive rather than `className`/camelCase DOM
 * property assignment.
 */
function buildWrapperElement(doc: Document, node: CanvasContentWrapperNode): HTMLElement {
  const el = doc.createElement(node.tagName);
  for (const [name, value] of Object.entries(node.attributes ?? {})) {
    el.setAttribute(name, value);
  }
  return el;
}

/**
 * Wraps every current child node of `body` (elements, text, comments — whatever GrapesJS actually
 * rendered there) in the given ancestor chain, outermost element first, then re-attaches the chain's
 * outermost element to `body`.
 *
 * @param body - The canvas iframe's `<body>` element (`editor.Canvas.getBody()`), already populated
 *   by GrapesJS's initial component render.
 * @param chain - The ancestor chain to wrap with, outermost first — see
 *   {@link CanvasContentWrapperNode}. `undefined` or `[]` is a no-op: the pre-existing "no wrapper"
 *   behavior every caller had before this module existed.
 * @complexity O(d + c) — d = chain depth (elements created), c = body's current child-node count
 *   (each moved once, no copying).
 */
export function applyCanvasContentWrapper({ body, chain }: { body: HTMLElement; chain: readonly CanvasContentWrapperNode[] | undefined }, _optional: Record<string, never> = {}): void {
  if (!chain) return;
  // `[]` is the same no-op as `undefined`; reading the innermost node here doubles as that length check.
  const innermostNode = chain[chain.length - 1];
  if (!innermostNode) return;
  // Re-entrancy guard — see WRAPPER_ROOT_MARKER's own doc.
  if (body.querySelector(`[${WRAPPER_ROOT_MARKER}]`)) return;

  const doc = body.ownerDocument;
  // Built innermost-first via `reduceRight` over the remaining ancestors (each level's element wraps
  // the previous result), seeded with the innermost level itself — so both ends of the chain are
  // plain `HTMLElement`s with no "maybe undefined" result to guard. (The old seed was `undefined`,
  // which forced an `if (!outermost || !innermost) return` the length guard above made unreachable.)
  const innermost = buildWrapperElement(doc, innermostNode);
  const outermost = chain.slice(0, -1).reduceRight<HTMLElement>((child, node) => {
    const el = buildWrapperElement(doc, node);
    el.appendChild(child);
    return el;
  }, innermost);
  outermost.setAttribute(WRAPPER_ROOT_MARKER, '');

  // Move body's existing children into the innermost wrapper level, preserving order. Snapshotted
  // into an array first — `body.childNodes` is a LIVE collection that would shrink out from under a
  // direct iteration as each node is moved.
  for (const child of Array.from(body.childNodes)) {
    innermost.appendChild(child);
  }

  body.appendChild(outermost);
}
