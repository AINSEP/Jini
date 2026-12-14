import { formatTableNumber, tableCellTitle, tableColumnFractionDigits } from '@jini-ai/core/text';

export interface DataTableColumn {
  readonly key: string;
  readonly label: string;
}

interface TableData {
  readonly columns: readonly { readonly key: string }[];
  readonly rows: readonly Record<string, unknown>[];
}

export interface TableSort {
  readonly key: string;
  readonly direction: 'ascending' | 'descending';
}

function isNumericValue(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
    && Number.isFinite(Number(value));
}

/** Infer numeric columns once for both providers; empty cells do not turn a numeric column into text.
 * @complexity O(c × r), c columns and r rows; no per-cell rescans during rendering. */
export function getNumericColumnKeys({ columns, rows }: TableData, _options = {}): ReadonlySet<string> {
  return new Set(columns.filter(({ key }) => {
    const values = rows.map((row) => row[key]).filter((value) => value !== null && value !== undefined && value !== '');
    return values.length > 0 && values.every(isNumericValue);
  }).map(({ key }) => key));
}

/** Sort a copy while preserving source indexes for host actions; missing values stay last in both directions.
 * @complexity O(r log r) time and O(r) space for r rows; the caller memoizes the result. */
export function sortTableRows({ rows, sort, numericKeys }: {
  readonly rows: TableData['rows'];
  readonly sort: TableSort | null;
  readonly numericKeys: ReadonlySet<string>;
}, _options = {}): { row: Record<string, unknown>; index: number }[] {
  const indexed = rows.map((row, index) => ({ row, index }));
  if (!sort) return indexed;
  const { key, direction } = sort;
  const multiplier = direction === 'ascending' ? 1 : -1;
  return indexed.sort((a, b) => {
    const left = a.row[key];
    const right = b.row[key];
    const leftEmpty = left === null || left === undefined || left === '';
    const rightEmpty = right === null || right === undefined || right === '';
    if (leftEmpty || rightEmpty) return Number(leftEmpty) - Number(rightEmpty);
    const compared = numericKeys.has(key)
      ? Number(left) - Number(right)
      : String(left).localeCompare(String(right));
    return compared * multiplier;
  });
}

/** What one cell shows: its text, and the full value as a `title` when long text may be cut off. */
export interface TableCellDisplay {
  readonly text: string;
  readonly title?: string | undefined;
}

/**
 * Display text for one typed cell. A finite number gets thousands separators and keeps its
 * fraction digits; numeric strings stay as the author wrote them (an ID such as "20123" must not
 * become "20,123"); objects and arrays show as JSON; null and undefined are empty. Only text cells
 * carry a `title`, since numbers are never truncated.
 */
export function tableCellDisplay(
  { value, numeric, locale, fractionDigits }: {
    readonly value: unknown; readonly numeric: boolean; readonly locale?: string | undefined;
    /** Pads a number to this many fraction digits (never rounds), so a column's decimals line up. */
    readonly fractionDigits?: number | undefined;
  },
  _options: Record<string, never> = {},
): TableCellDisplay {
  const text = cellValueText({ value, locale, fractionDigits });
  return numeric ? { text } : { text, title: tableCellTitle(text) };
}

/**
 * Per numeric column, the fraction digits its numbers pad to so decimals line up (24,810.50 over
 * 12,400.00), from the body rows and the totals record. Columns that are not numeric are absent.
 */
export function numericColumnFractionDigits(
  { columns, rows, totals, numericKeys }: TableData & {
    readonly totals?: Readonly<Record<string, unknown>> | undefined;
    readonly numericKeys: ReadonlySet<string>;
  },
  _options: Record<string, never> = {},
): ReadonlyMap<string, number> {
  const all = totals ? [...rows, totals] : rows;
  return new Map(columns.filter(({ key }) => numericKeys.has(key))
    .map(({ key }) => [key, tableColumnFractionDigits(all.map((row) => row[key]))]));
}

function cellValueText(
  { value, locale, fractionDigits }: {
    readonly value: unknown; readonly locale?: string | undefined; readonly fractionDigits?: number | undefined;
  },
): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return formatTableNumber({ value, locale, minimumFractionDigits: fractionDigits });
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** The label a totals row shows in its first column when the totals record leaves that cell empty. */
export const TOTALS_ROW_LABEL = 'Total';

/**
 * The cells of an optional totals row, keyed like the body rows. The first column falls back to
 * "Total" when the record has no value for it, so the row is always labelled.
 */
export function tableTotalsCells(
  { columns, totals, numericKeys, locale, fractionDigits }: {
    readonly columns: readonly { readonly key: string }[];
    readonly totals: Readonly<Record<string, unknown>>;
    readonly numericKeys: ReadonlySet<string>;
    readonly locale?: string | undefined;
    /** Per-column padding from {@link numericColumnFractionDigits}, so totals line up with the body. */
    readonly fractionDigits?: ReadonlyMap<string, number> | undefined;
  },
  _options: Record<string, never> = {},
): (TableCellDisplay & { readonly key: string; readonly numeric: boolean })[] {
  return columns.map(({ key }, index) => {
    const numeric = numericKeys.has(key);
    const value = totals[key];
    const unlabelled = index === 0 && cellValueText({ value }) === '';
    const display = unlabelled
      ? { text: TOTALS_ROW_LABEL }
      : tableCellDisplay({ value, numeric, locale, fractionDigits: fractionDigits?.get(key) });
    return { key, numeric, ...display };
  });
}
