import { OfficeError } from '../core/errors.js';

export type SlideCellValue = string | number | boolean | null;
export interface SlideWorksheet {
  rows: number;
  columns: number;
  cells: Iterable<{ row: number; column: number; value: SlideCellValue }>;
}
import type { ChartData, ChartSource } from './schema.js';

function coordinate(value: string) {
  const match = /^([A-Z]+)([1-9]\d*)$/u.exec(value);
  if (!match) throw new OfficeError('invalid-range', 'Enter a range such as A1:B8.');
  const column = [...match[1]!].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);
  return { row: Number(match[2]) - 1, column: column - 1 };
}

type Coordinate = ReturnType<typeof coordinate>;
type Range = { start: Coordinate; end: Coordinate };
type Pair = [SlideCellValue, SlideCellValue];

function sheetRange(sheet: SlideWorksheet, range: string): Range {
  const [first = '', last = ''] = range.split(':');
  const start = coordinate(first);
  const end = coordinate(last);
  if (end.column !== start.column + 1 || end.row < start.row) {
    throw new OfficeError('invalid-range', 'Choose two adjacent columns with rows in ascending order.');
  }
  if (end.column >= sheet.columns || end.row >= sheet.rows) throw new OfficeError('invalid-range', 'The range extends outside the worksheet.');
  return { start, end };
}

function readPairs(sheet: SlideWorksheet, { start, end }: Range) {
  const rows = new Map<number, Pair>();
  for (const { row, column, value } of sheet.cells) {
    if (row < start.row || row > end.row || column < start.column || column > end.column) continue;
    const pair = rows.get(row) ?? [null, null];
    pair[column - start.column] = value;
    rows.set(row, pair);
  }
  return rows;
}

function chartNumber(text: string): number {
  const trimmed = text.trim();
  // Validate comma grouping before stripping it so ambiguous separators stay invalid.
  const formatted = /^([+-]?)\s*([$€£¥]?)\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(%?)$/u.exec(trimmed);
  // A percent is plotted in percentage points because chart labels use plain numbers.
  if (formatted && !(formatted[2] && formatted[5])) {
    return Number(formatted[1] + formatted[3]!.replaceAll(',', '') + (formatted[4] ?? ''));
  }
  return Number(trimmed);
}

function chartPoint([label, raw]: Pair, row: number, column: number) {
  if (raw === null || raw === '') return;
  const value = typeof raw === 'string' && raw.trim() ? chartNumber(raw) : raw;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new OfficeError('invalid-range', `The value on row ${row + 1}, column ${column + 1} must be a number. Found ${JSON.stringify(String(raw))}.`);
  return { label: String(label ?? '').trim().slice(0, 80) || `Row ${row + 1}`, value };
}

function assertRowLimit(rows: number, limit: number) {
  if (rows > limit) throw new OfficeError('invalid-range', `A slide chart can plot at most ${limit} rows. The range has ${rows}.`);
}

function seriesName(header: unknown): string {
  return String(header ?? '').trim().slice(0, 80) || 'Value';
}

export function pointsFrom(sheet: SlideWorksheet, source: ChartSource,
  { maxRows = Infinity }: { maxRows?: number | undefined } = {}): ChartData {
  const range = sheetRange(sheet, source.range);
  const { start, end } = range;
  const firstRow = start.row + Number(source.headers);
  assertRowLimit(end.row - firstRow + 1, maxRows);
  const rows = readPairs(sheet, range);
  const points: ChartData['points'] = [];
  for (let row = firstRow; row <= end.row; row++) {
    const pair = rows.get(row);
    const point = pair && chartPoint(pair, row, end.column);
    if (point) points.push(point);
  }
  if (!points.length) throw new OfficeError('invalid-range', 'The range contains no numeric values.');
  return { series: seriesName(source.headers ? rows.get(start.row)?.[1] : null), points };
}
