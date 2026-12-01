import type { DefaultTreeAdapterMap } from "parse5";

/** Bound synchronous HTML parsers independently of the HTTP response byte limit. */
export const MAX_HTML_CHARS = 1_000_000;

/** Return a bounded prefix without splitting UTF-16; fetch projections expose its truncation flag.
 * All projections use the fixed ceiling; raw output has its separate transport cap.
 * O(1) decision plus O(cap) prefix allocation; raw body output keeps its separate transport cap.
 */
export function boundHtml({ html }: { html: string }) {
  const limit = MAX_HTML_CHARS;
  const end = /[\uDC00-\uDFFF]/.test(html[limit] ?? "") ? limit - 1 : limit;
  return html.length > limit ? { html: html.slice(0, end), truncated: true } : { html, truncated: false };
}

/** Both projections use parse5's element discriminator before reading element fields. */
export function isElement(node: DefaultTreeAdapterMap["node"]): node is DefaultTreeAdapterMap["element"] {
  return "tagName" in node;
}
