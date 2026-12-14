/**
 * Display rules shared by every table Jini renders (data tables, the charts fallback and
 * markdown tables), so a number reads the same in each. Pure: no DOM, no React.
 */

/** Text that stands for "no value" and must not turn a numeric column into a text column. */
const EMPTY_CELL_TEXT = new Set(['', '-', '–', '—', 'n/a', 'N/A', 'NA', '?']);

/**
 * A displayed number as people write one in a report: optional sign or accounting parentheses,
 * optional currency symbol, grouped or plain digits, optional decimals, and an optional unit
 * suffix (%, k, M, B, x). `$1,234.50`, `-3.2%`, `(120)`, `1.2k`, `€900`, `4x` all match.
 */
const NUMERIC_CELL_TEXT =
  /^[+\-−]?\(?[+\-−]?[$€£¥₹]?\s?(?:\d{1,3}(?:[,\s  ]\d{3})+|\d+)?(?:\.\d+)?\s?(?:%|[kKmMbB]|bps|x)?\)?$/;

/** Shortest text that gets a `title` tooltip; shorter text is never cut off by the cell width. */
export const TABLE_CELL_TITLE_MIN_LENGTH = 24;

/** True when the cell carries no value (blank or a dash placeholder). */
export function isEmptyCellText(text: string): boolean {
  return EMPTY_CELL_TEXT.has(text.trim());
}

/**
 * True when `text` is a written number (see NUMERIC_CELL_TEXT). Needs at least one digit, so a
 * bare `$` or `%` is text.
 * @example isNumericCellText('$1,234.50') // true
 * @example isNumericCellText('Q3 2025') // false
 */
export function isNumericCellText(text: string): boolean {
  const trimmed = text.trim();
  return /\d/.test(trimmed) && NUMERIC_CELL_TEXT.test(trimmed);
}

/**
 * Indexes of the columns whose every non-empty body cell is a written number. A column of only
 * empty cells is text. Rows may be ragged; a missing cell counts as empty.
 * @complexity O(c × r) for c columns and r rows.
 */
export function numericTextColumns(
  { rows, columnCount }: { readonly rows: readonly (readonly string[])[]; readonly columnCount: number },
  _options: Record<string, never> = {},
): ReadonlySet<number> {
  const numeric = new Set<number>();
  for (let column = 0; column < columnCount; column += 1) {
    const values = rows.map((row) => row[column] ?? '').filter((text) => !isEmptyCellText(text));
    if (values.length > 0 && values.every(isNumericCellText)) numeric.add(column);
  }
  return numeric;
}

/** Fraction digits the number was written with, so formatting never rounds a value away. */
function fractionDigits(value: number): number {
  const [mantissa = '', exponent] = String(Math.abs(value)).split('e');
  const written = mantissa.split('.')[1]?.length ?? 0;
  const shift = exponent === undefined ? 0 : Number(exponent);
  return Math.min(20, Math.max(0, written - shift));
}

/**
 * A typed number with thousands separators and every fraction digit it was written with:
 * 1234567 → "1,234,567", 0.0423 → "0.0423", 1234.5 → "1,234.5". Non-finite numbers are returned
 * as written. `locale` defaults to the runtime's.
 */
export function formatTableNumber(
  { value, locale }: { readonly value: number; readonly locale?: string | undefined },
  _options: Record<string, never> = {},
): string {
  if (!Number.isFinite(value)) return String(value);
  const digits = fractionDigits(value);
  return new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

/** The `title` a text cell carries so a value cut off with an ellipsis can still be read in full. */
export function tableCellTitle(text: string): string | undefined {
  return text.length >= TABLE_CELL_TITLE_MIN_LENGTH ? text : undefined;
}
