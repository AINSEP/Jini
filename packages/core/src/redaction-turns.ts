/**
 * @module core/redaction-turns
 *
 * {@link redactSecrets} for a text too long to mask in one go, such as a large log file. The text is
 * read in windows, each with a margin of context on both sides; a window keeps the spans that start
 * in its own part, and the event loop gets a turn between windows. The output is that of
 * `redactSecrets`, with one limit: a quoted value that runs over line breaks past the margin is
 * masked to the end of the last line read, not to its far closing quote.
 */
import { collectSpans } from './redaction-collectors.js';
import { JSON_ESCAPED_RE } from './redaction-escaped.js';
import { mergeSpans, type Span } from './redaction-spans.js';
import type { SecretRedactionOptions } from './redaction-patterns.js';

export interface TurnedRedactionOptions extends Pick<SecretRedactionOptions, 'extraPatterns'> {
  /** Characters each window is responsible for. Default 128 Ki. */
  windowChars?: number | undefined;
  /** Context read before and after them; doubled while a value runs past it. Default 16 Ki. */
  marginChars?: number | undefined;
}

// A span ending this close to where a window was cut off may have been cut short by it.
const CUT_SLACK = 256;

interface Range {
  start: number;
  end: number;
}

interface Reading {
  text: string;
  margin: number;
  escaped: boolean;
  extraPatterns: SecretRedactionOptions['extraPatterns'];
}

export async function redactSecretsInTurns(
  { input }: { input: string },
  { windowChars = 128 * 1024, marginChars = 16 * 1024, extraPatterns }: TurnedRedactionOptions = {},
): Promise<string> {
  const windows = windowRanges({ text: input, size: Math.max(1, windowChars) });
  const margin = Math.max(1, marginChars);
  const reading = { text: input, margin, extraPatterns, escaped: await hasEscapedText({ text: input, windows, margin }) };
  const output = maskedOutput(input);
  let open: Span[] = [];
  for (const window of windows) {
    if (window.start > 0) await turn();
    for (const span of ownSpans(reading, window)) open.push(span);
    open = output.settle(open, window.end);
  }
  output.settle(open, Number.POSITIVE_INFINITY);
  return output.finish();
}

function turn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** The parts of `text` in order, each cut after a line break where its second half holds one. */
function windowRanges({ text, size }: { text: string; size: number }): Range[] {
  const windows: Range[] = [];
  for (let start = 0; start < text.length;) {
    const limit = Math.min(text.length, start + size);
    // Searched in a slice: searching the whole text backwards costs its length again for every window.
    const half = start + Math.ceil(size / 2);
    const line = limit === text.length ? -1 : text.slice(half, limit).lastIndexOf('\n');
    const end = line < 0 ? limit : half + line + 1;
    windows.push({ start, end });
    start = end;
  }
  return windows;
}

/** Whether any part of the text holds escaped JSON, which makes every part worth reading unescaped. */
async function hasEscapedText({ text, windows, margin }: { text: string; windows: readonly Range[]; margin: number }): Promise<boolean> {
  for (const { start, end } of windows) {
    if (start > 0) await turn();
    if (JSON_ESCAPED_RE.test(text.slice(start, end + margin))) return true;
  }
  return false;
}

/** The spans that start in `window`, read again with a wider margin while one of them may be cut short. */
function ownSpans({ text, margin, escaped, extraPatterns }: Reading, window: Range): Span[] {
  for (let extra = margin; ; extra *= 2) {
    const from = Math.max(0, window.start - extra);
    const to = Math.min(text.length, window.end + extra);
    const own = collectSpans({ text: text.slice(from, to) }, { extraPatterns: extraPatterns ?? [], escaped })
      .map((span) => ({ ...span, start: span.start + from, end: span.end + from }))
      .filter((span) => span.start >= window.start && span.start < window.end);
    if (to === text.length || own.every((span) => span.end < to - CUT_SLACK)) return own;
  }
}

/** Writes the masked text as spans become final. */
function maskedOutput(text: string) {
  const parts: string[] = [];
  let cursor = 0;
  return {
    /** Masks every merged span ending before `boundary` and returns the spans a later window may still extend. */
    settle(spans: Span[], boundary: number): Span[] {
      for (const merged of mergeSpans(spans)) {
        if (merged.end >= boundary) return spans.filter((span) => span.start >= merged.start);
        parts.push(text.slice(cursor, merged.start), `[REDACTED:${merged.category}]${merged.suffix ?? ''}`);
        cursor = merged.end;
      }
      return [];
    },
    finish: (): string => parts.join('') + text.slice(cursor),
  };
}
