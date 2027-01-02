// Only these targets become anchors; anything else (`javascript:`, `data:`, protocol-relative
// `//host`) stays literal text, since the text is untrusted model output.
export const SAFE_LINK_HREF = /^(?:https?:\/\/|mailto:|\/(?![/\\])|#)/iu;

/** Whether untrusted Markdown may link to `href`. `relative` also allows `./` and `../` targets, for documents
 * that link to their neighbours. A browser drops tabs and line breaks from an address, so they are
 * dropped before the check too. @complexity O(href length). */
export function isSafeLinkHref({ href }: { href: string }, { relative = false }: { relative?: boolean } = {}): boolean {
  const address = href.replace(/[\t\n\r]/g, '');
  return SAFE_LINK_HREF.test(address) || (relative && /^\.\.?\//.test(address));
}
