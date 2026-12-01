/** Remove complete artifact blocks from the display copy of a chat turn. */
import { computeSkipRanges, isRealArtifactOpenAt, rangeContains, type Range } from './markdown-context.js';

const OPEN = '<artifact';
const CLOSE = '</artifact>';

function findUnskipped(content: string, needle: string, fromIndex: number, ranges: ReadonlyArray<Range>): number {
  let from = fromIndex;
  // `needle` (always `CLOSE`, non-empty) makes `content.indexOf` itself
  // return -1 once `from` runs past `content.length` — the loop always exits
  // through the `idx === -1` check below, so no bounded `while` or trailing
  // fallback return is needed for this to provably terminate.
  for (;;) {
    const idx = content.indexOf(needle, from);
    if (idx === -1) return -1;
    if (!rangeContains({ ranges: ranges, p: idx })) return idx;
    from = idx + needle.length;
  }
}

// Like `findUnskipped(OPEN, …)` but also rejects prefix-shared literals like
// `<artifactual` — only `<artifact` followed by whitespace counts as a real
// protocol open.
function findRealOpen(content: string, fromIndex: number, ranges: ReadonlyArray<Range>): number {
  let from = fromIndex;
  // Same reasoning as findUnskipped: `OPEN` is a fixed non-empty literal, so
  // `content.indexOf` alone provides the bound safety once `from` runs past
  // `content.length` — no separate bounded `while` is needed.
  for (;;) {
    const idx = content.indexOf(OPEN, from);
    if (idx === -1) return -1;
    if (rangeContains({ ranges: ranges, p: idx }) || !isRealArtifactOpenAt({ content: content, idx: idx })) {
      from = idx + OPEN.length;
      continue;
    }
    return idx;
  }
}

// For complete (non-streaming) content, an unclosed fence renders as a code
// block extending to end of input — the stripper mirrors that, otherwise a
// literal `<artifact …>` tucked into a trailing code example (no trailing
// newline) gets treated as a real protocol tag and eaten.
function completeContentSkipRanges({ content }: { content: string }): Range[] {
  const { ranges, unclosedFenceStart } = computeSkipRanges({ buffer: content });
  return unclosedFenceStart !== null ? [...ranges, [unclosedFenceStart, content.length]] : ranges;
}

/** Positions of a complete real block: its `<artifact`, the open tag's `>`, and its `</artifact>`. */
type ArtifactBlock = { open: number; openEnd: number; close: number };

/**
 * The first complete real `<artifact …>…</artifact>` block at or after
 * `fromIndex`, or `null` when there is no real open, the open tag never
 * terminates with `>`, or no real close follows it.
 */
function findCompleteArtifactBlock(
  { content, ranges }: { content: string; ranges: ReadonlyArray<Range> },
  { fromIndex = 0 }: { fromIndex?: number } = {},
): ArtifactBlock | null {
  const open = findRealOpen(content, fromIndex, ranges);
  if (open === -1) return null;
  const openEnd = content.indexOf('>', open);
  if (openEnd === -1) return null;
  const close = findUnskipped(content, CLOSE, openEnd, ranges);
  return close === -1 ? null : { open, openEnd, close };
}

/**
 * Remove the first real `<artifact …>…</artifact>` block from `content`.
 *
 * "Real" excludes any `<artifact` substring that a Markdown-rendering chat
 * surface would render as inline code or part of a fenced code block —
 * those are literal recitations of the protocol and must survive intact,
 * otherwise a rendered reply gets silently truncated mid-explanation.
 *
 * If no real open tag exists, `content` is returned unchanged. If a real
 * open exists but no matching real close is found, `content` is also
 * returned unchanged (refusing to strip is safer than truncating to
 * end-of-string when a tag is malformed or still streaming).
 *
 * @complexity O(n) in `content.length` — one skip-range computation plus a
 *   pair of linear scans for the open/close tags.
 */
export function stripArtifact({ content }: { content: string }): string {
  const block = findCompleteArtifactBlock({ content, ranges: completeContentSkipRanges({ content }) });
  if (!block) return content;
  return (content.slice(0, block.open) + content.slice(block.close + CLOSE.length)).trim();
}
