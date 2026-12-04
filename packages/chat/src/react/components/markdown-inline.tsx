import type { ReactNode } from 'react';
import { MarkdownLink } from './MarkdownLink.js';

// Inline pass: `code`, [label](url) links, **bold**, *italic*/_italic_, bare http(s) autolinks.
// Processes left-to-right with a single regex alternation so spans never
// nest incorrectly across kinds.
//
// `_italic_` follows CommonMark's word-boundary rule: an `_` with a letter,
// digit or `_` on its outer side never opens or closes emphasis, and an `_`
// between two word characters inside the span is content. The plain
// `_[^_]+_` this replaced matched intraword, so a tool-result name like
// `ANALYTICS_ROOT_KEY_SEED` rendered as `ANALYTICS<em>ROOT</em>KEY_SEED`.
// `*` stays permissive — CommonMark allows intraword `*` emphasis.
const UNDERSCORE_EM = String.raw`(?<![\p{L}\p{N}_])_(?![\s_])(?:[^_]|_(?=[\p{L}\p{N}]))+?(?<!\s)_(?![\p{L}\p{N}_])`;
// `[label](url)`: the URL may hold one level of balanced parentheses (`Foo_(bar)`), and the whole
// link may itself sit inside parentheses (`([edit](/admin/pages/x))`) — the outer `)` is left as text.
const MD_LINK = String.raw`\[[^\]\n]+\]\((?:[^()\s]|\([^()\s]*\))+\)`;
const MD_LINK_PARTS = /^\[([^\]\n]+)\]\((.+)\)$/u;
const INLINE_RE = new RegExp(String.raw`(\x60[^\x60]+\x60)|(${MD_LINK})|(\*\*[^*]+\*\*)|(\*[^*]+\*|${UNDERSCORE_EM})|(https?:\/\/[^\s)]+)`, 'gu');

// Only these targets become anchors; anything else (`javascript:`, `data:`, protocol-relative
// `//host`) stays literal text, since the text is untrusted model output.
export const SAFE_LINK_HREF = /^(?:https?:\/\/|mailto:|\/(?!\/)|#)/iu;
// Own-or-other link handling (and the new-tab icon after an own link) lives in `MarkdownLink`: owner
// decision 2026-11-21, reversing 2026-10-08's "every link opens a new tab". ChatPane's click guard
// (`useChatPaneNewTabLinks`) applies the same split to links this renderer does not draw.

function renderMarkdownLink(source: string, key: number): ReactNode {
  // `MD_LINK` already matched `source`, so these two groups always capture.
  const [, label, href] = MD_LINK_PARTS.exec(source)!;
  if (!SAFE_LINK_HREF.test(href!)) return source;
  return <MarkdownLink key={key} href={href!}>{renderInline(label!)}</MarkdownLink>;
}

export function renderInline(text: string): ReactNode {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  // A fresh copy per call, not the shared `g` regex: a link label recurses into this function
  // mid-loop, and a shared `lastIndex` would be reset under the outer scan.
  const inlineRe = new RegExp(INLINE_RE);
  let match: RegExpExecArray | null = inlineRe.exec(text);
  while (match !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const whole = match[0];
    nodes.push(renderInlineToken({ match, key }));
    key += 1;
    // `whole` is `match[0]` — a successful `RegExpExecArray` always has a
    // defined (if possibly empty) full-match string at index 0, so this
    // fallback is unreachable (same dead-fallback reasoning as above).
    lastIndex = match.index + whole!.length;
    match = inlineRe.exec(text);
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function renderInlineToken({ match, key }: { match: RegExpExecArray; key: number }): ReactNode {
  const [, code, mdLink, bold, italic, link] = match;
  if (code) return <code key={key}>{code.slice(1, -1)}</code>;
  if (mdLink) return renderMarkdownLink(mdLink, key);
  if (bold) return <strong key={key}>{renderInline(bold.slice(2, -2))}</strong>;
  if (italic) return <em key={key}>{renderInline(italic.slice(1, -1))}</em>;
  if (link) return <MarkdownLink key={key} href={link}>{link}</MarkdownLink>;
  return null;
}
