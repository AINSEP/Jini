/**
 * Cuts for failure text. A secret that is cut through can lose the shape the redaction patterns
 * match, so a cut that removes text also removes the word it broke. A leaf module with no imports.
 */

/** Left in place of text that was one unbroken word, so nothing of it could be kept. */
const CUT_NOTE = '[cut]';
const SPACE = /\s/;

/**
 * The first `max` UTF-16 code units of `text`, without the word the limit broke. Text within the
 * limit comes back unchanged.
 * @complexity O(max).
 */
export function keepTextStart({ text, max }: { text: string; max: number }): string {
  if (text.length <= max) return text;
  let end = max;
  if (!SPACE.test(text.charAt(end))) {
    while (end > 0 && !SPACE.test(text.charAt(end - 1))) end -= 1;
  }
  return text.slice(0, end).trimEnd() || CUT_NOTE;
}

/**
 * The last `max` UTF-16 code units of `text`, without the word the limit broke. Text within the
 * limit comes back unchanged.
 * @complexity O(text length).
 */
export function keepTextEnd({ text, max }: { text: string; max: number }): string {
  if (text.length <= max) return text;
  const tail = text.slice(-max);
  if (SPACE.test(text.charAt(text.length - tail.length - 1))) return tail.trimStart() || CUT_NOTE;
  return dropBrokenStart({ text: tail });
}

/**
 * For text whose start is already known to be cut off (a rolling byte buffer): drops the first,
 * possibly broken, word.
 * @complexity O(text length).
 */
export function dropBrokenStart({ text }: { text: string }): string {
  const space = text.search(SPACE);
  return (space === -1 ? '' : text.slice(space).trimStart()) || CUT_NOTE;
}
