/**
 * @module label-fit
 *
 * Sizes axis chrome to the labels it carries, so a label is cut only when no layout can show it.
 * Owner report 2026-12-14: "Linke…" and "Pinter…" appeared although they fit their band, because every
 * label got its band less 4px and the axis always reserved three lines.
 *
 * Widths are estimated from per-character em widths of a typical sans-serif rather than measured in
 * the DOM: the plan must exist before the first paint (it sets the axis height), it must be the same in
 * every environment, and it errs slightly wide so a label that is predicted to fit does fit.
 */

const NARROW = /[iIjl.,:;'|!·]/;
const MEDIUM = /[frt()[\]\- / ]/;
const WIDE = /[mwMW%@]/;
const CAPITAL = /[A-Z]/;

/** Width of one character in em: narrow letters, medium punctuation, wide letters, capitals, the rest. */
function emWidth(char: string): number {
  if (NARROW.test(char)) return 0.25;
  if (MEDIUM.test(char)) return 0.3;
  if (WIDE.test(char)) return 0.85;
  if (CAPITAL.test(char)) return 0.68;
  return 0.56;
}

/**
 * Estimated rendered width of `text` in px.
 * @complexity O(n) time, O(1) space for n characters; no I/O.
 */
export function estimateTextWidth({ text, fontSize }: { readonly text: string; readonly fontSize: number }, _options: Record<string, never> = {}): number {
  let em = 0;
  for (const char of text) em += emWidth(char);
  return em * fontSize;
}

/** Type sizes tried largest first; below the smallest the text stops being comfortable to read. */
const FONT_SIZES = [12, 11, 10] as const;
const LINE_HEIGHT = 14;
/** Tick margin (10) plus the axis line's breathing room. */
const AXIS_CHROME = 16;
const MAX_LINES = 3;

export interface CategoryLabelPlan {
  /** Type size, in px. */
  readonly fontSize: number;
  /** Lines the longest label wraps onto, at most three. */
  readonly lines: number;
  /** Axis height that holds those lines, in px. */
  readonly height: number;
}

/** Lines `label` needs when wrapped greedily on spaces into `slot` px; a word wider than the slot stays on one line (and is cut). */
function wrappedLines({ label, slot, fontSize }: { readonly label: string; readonly slot: number; readonly fontSize: number }): number {
  let lines = 1;
  let used = 0;
  const space = estimateTextWidth({ text: ' ', fontSize });
  for (const word of label.split(/[ \t]+/).filter(Boolean)) {
    const width = estimateTextWidth({ text: word, fontSize });
    if (used > 0 && used + space + width > slot) { lines += 1; used = width; } else { used += (used > 0 ? space : 0) + width; }
  }
  return Math.min(lines, MAX_LINES);
}

const longestWord = (label: string, fontSize: number): number =>
  Math.max(0, ...label.split(/[ \t]+/).map((word) => estimateTextWidth({ text: word, fontSize })));

/**
 * Choose the type size and axis height for a row of category labels.
 * The size is the largest of 12/11/10 px at which no word is wider than its slot; if even 10px cannot hold
 * some word, 12px is kept and that word ends in an ellipsis (it is truly cut).
 * @param input The labels as drawn, and the width each one may use.
 * @returns Type size, lines used (max three) and the axis height that holds them.
 * @complexity O(characters x 3 sizes) time, O(1) extra space; no I/O.
 */
export function planCategoryLabels(
  { labels, slot }: { readonly labels: readonly string[]; readonly slot: number },
  _options: Record<string, never> = {},
): CategoryLabelPlan {
  const fontSize = FONT_SIZES.find((size) => labels.every((label) => longestWord(label, size) <= slot)) ?? FONT_SIZES[0];
  const lines = Math.max(1, ...labels.map((label) => wrappedLines({ label, slot, fontSize })));
  return { fontSize, lines, height: lines * LINE_HEIGHT + AXIS_CHROME };
}

/** Room an axis title takes beside the ticks. */
const TITLE_ROOM = 24;

/**
 * Width of the value axis: the widest formatted tick, the gap to the plot, and the axis title if any.
 * @complexity O(characters) time, O(1) extra space; no I/O.
 */
export function yAxisWidth({ tickTexts, hasTitle }: { readonly tickTexts: readonly string[]; readonly hasTitle: boolean }, _options: Record<string, never> = {}): number {
  const widest = Math.max(0, ...tickTexts.map((text) => estimateTextWidth({ text, fontSize: 12 })));
  return Math.max(36, Math.ceil(widest) + 14) + (hasTitle ? TITLE_ROOM : 0);
}
