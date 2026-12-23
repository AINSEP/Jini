/**
 * @module core/redaction-escaped
 *
 * A JSON string written inside other text (`{\"password\":\"x\"}`, `https:\/\/...`) carries
 * backslashes that hide the shapes the rules look for. This reads one level of those escapes back
 * and says where each character of the result sits in the original, so the same rules can run on
 * it and mask the original in place.
 */

/** Text worth reading unescaped: an escaped quote beside a label or an object, after `Bearer`, or
 * an escaped `//`. A quoted word inside an ordinary string (`say \"hi\"`) is not one of these. */
export const JSON_ESCAPED_RE = /\\"\s*[:=]|[:=]\s*\\"|\{\\"|\bBearer\s+\\+"|\\\/\\\//i;

const ESCAPE_RE = /\\(?:(["\\/])|([bfnrt])|u([0-9a-fA-F]{4}))/g;
const CONTROLS: Readonly<Record<string, string>> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

export interface UnescapedText {
  decoded: string;
  /** The index in the original text of the character at `position` in `decoded`. */
  originalIndex: (position: number) => number;
}

/** @complexity O(n) time and O(e) extra space for e escapes; each lookup is O(log e). */
export function unescapeJsonText({ text }: { text: string }): UnescapedText {
  const at: number[] = [];
  const removed: number[] = [];
  let total = 0;
  const decoded = text.replace(ESCAPE_RE, (escape: string, literal: string | undefined, control: string | undefined, hex: string | undefined, offset: number) => {
    at.push(offset - total);
    total += escape.length - 1;
    removed.push(total);
    return literal ?? (control === undefined ? String.fromCharCode(Number.parseInt(hex!, 16)) : CONTROLS[control]!);
  });
  return { decoded, originalIndex: (position) => position + removedBefore({ at, removed, position }) };
}

function removedBefore({ at, removed, position }: { at: readonly number[]; removed: readonly number[]; position: number }): number {
  let low = 0;
  let high = at.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (at[middle]! < position) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? 0 : removed[low - 1]!;
}
