/**
 * @file Shows the words heard during a hold in the composer's textarea, then takes them out again
 * just before the final transcript is inserted, so exactly one copy stays.
 *
 * The preview sits where an appended transcript lands: at the end of the draft, after one space.
 * Every write goes through `setRangeText` and a bubbling `input` event, so a controlled React
 * textarea follows. The person's text always wins: once the box differs from what was written here,
 * the hold stops previewing.
 */

export interface HoldPreview {
  /** Show the words heard so far. */
  show(words: string): void;
  /** Take the preview out before insertion. Returns the part of the transcript still to insert. */
  settle(transcript: string): string;
  /** Take the preview out without inserting anything. */
  discard(): void;
}

interface Shown {
  words: string;
  /** Where the preview starts, what it wrote there and the draft text it replaced. */
  start: number;
  segment: string;
  tail: string;
  /** The whole value right after the write. */
  written: string;
}

function write(textarea: HTMLTextAreaElement, text: string, range: { start: number; end: number }): void {
  const { selectionStart, selectionEnd, value } = textarea;
  const caretAtEnd = selectionStart === value.length && selectionEnd === value.length;
  textarea.setRangeText(text, range.start, range.end, "preserve");
  if (caretAtEnd) textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Removes the preview only where it was put, and not if the person has since extended its last word. */
function removeInPlace(textarea: HTMLTextAreaElement, { start, segment, tail }: Shown): boolean {
  const { value } = textarea;
  const end = start + segment.length;
  if (value.slice(start, end) !== segment || /^\S/.test(value.slice(end))) return false;
  write(textarea, tail, { start, end });
  return true;
}

const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);

function comparisonWord(word: string) {
  const points = Array.from(word);
  let start = 0;
  while (start < points.length && /\p{P}/u.test(points[start]!)) start += 1;
  while (points.length && /\p{P}/u.test(points[points.length - 1]!)) points.pop();
  return points.slice(start).join("") || word;
}
const comparisonWords = (text: string) => wordsOf(text).map(comparisonWord);

/** How many of the previewed words the box still holds, not counting those the draft already had. */
function wordsStillThere(shown: Shown, value: string): number {
  const extra = new Map<string, number>();
  for (const word of comparisonWords(value)) extra.set(word, (extra.get(word) ?? 0) + 1);
  for (const word of comparisonWords(shown.written.slice(0, shown.start) + shown.tail)) extra.set(word, (extra.get(word) ?? 0) - 1);
  let there = 0;
  for (const word of comparisonWords(shown.words)) {
    const left = extra.get(word) ?? 0;
    if (left > 0) there += 1;
    extra.set(word, left - 1);
  }
  return there;
}

/**
 * For a box the person changed, so the preview stays as their text. If at least half of the
 * previewed words are still there, only the words after them are inserted, never a second copy.
 * If they are gone (deleted or sent), the whole transcript is inserted once.
 */
function notYetThere(shown: Shown, transcript: string, value: string): string {
  const there = wordsStillThere(shown, value);
  const count = wordsOf(shown.words).length;
  return there > 0 && there * 2 >= count ? wordsOf(transcript).slice(count).join(" ") : transcript;
}

/** One per hold. The textarea is resolved again on each use, because a host may replace it. */
export function createComposerPreview(resolve: () => HTMLTextAreaElement | null): HoldPreview {
  let last = resolve();
  // The draft as the hold began: a change before the first preview also ends previewing.
  const draft = last?.value;
  let shown: Shown | undefined;
  let stopped = false;

  function current(): HTMLTextAreaElement | null {
    last = resolve() ?? (last?.isConnected ? last : null);
    return last;
  }

  return {
    show(words) {
      if (stopped || !words) return;
      const textarea = current();
      if (!textarea || textarea.value !== (shown ? shown.written : draft)) {
        stopped = true;
        return;
      }
      const { value } = textarea;
      const base = shown ? value.slice(0, shown.start) + shown.tail : value;
      const start = base.trimEnd().length;
      const segment = (start > 0 ? " " : "") + words;
      shown = { words, start, segment, tail: base.slice(start), written: base.slice(0, start) + segment };
      write(textarea, segment, { start, end: value.length });
    },
    settle(transcript) {
      stopped = true;
      // Nothing was shown, so nothing is touched: restoring the draft would undo the person's edits.
      const textarea = shown ? current() : null;
      if (!shown || !textarea || removeInPlace(textarea, shown)) return transcript;
      return notYetThere(shown, transcript, textarea.value);
    },
    discard() {
      stopped = true;
      const textarea = shown ? current() : null;
      if (shown && textarea) removeInPlace(textarea, shown);
    },
  };
}
