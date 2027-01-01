import type { SheetCell, SheetFormat, Worksheet } from './ports.js';
import { OfficeError } from '../core/errors.js';
export interface SheetLimits {
  rows?: number;
  columns?: number;
  cells?: number;
  cellChars?: number;
  formulaChars?: number;
  queryRows?: number;
  saveRows?: number;
  sqlChars?: number;
  gridBytes?: number;
  fileBytes?: number;
  zipEntries?: number;
  expandedZipBytes?: number;
  tabs?: number;
  readCells?: number;
  charts?: number;
  chartRows?: number;
}

export const sheetLimits = {
  rows: 1_048_576,
  columns: 16_384,
  gridBytes: 6_000_000,
} as const satisfies SheetLimits;

const limitText: Record<keyof SheetLimits, [limit: string, action: string]> = {
  rows: ['rows per tab', 'Use fewer rows.'],
  columns: ['columns per tab', 'Use fewer columns.'],
  cells: ['cells', 'Use a smaller sheet or range.'],
  cellChars: ['characters per cell', 'Shorten the cell text.'],
  formulaChars: ['characters per formula', 'Shorten the formula.'],
  queryRows: ['query result rows', 'Add a SQL LIMIT or filter the results.'],
  saveRows: ['saved query rows', 'Add a SQL LIMIT or filter the results.'],
  sqlChars: ['SQL characters', 'Shorten the query.'],
  gridBytes: ['grid size in bytes', 'Remove some formatting or images, or split the workbook.'],
  fileBytes: ['file size in bytes', 'Use a smaller file or split the workbook.'],
  zipEntries: ['files inside the XLSX workbook', 'Remove some sheets or embedded objects and save a new copy.'],
  expandedZipBytes: ['expanded XLSX size in bytes', 'Remove some data or images, or split the workbook.'],
  tabs: ['worksheet tabs', 'Remove a tab or split the workbook.'],
  readCells: ['cells per read', 'Read a smaller range.'],
  charts: ['charts per workbook', 'Remove a chart or split the workbook.'],
  chartRows: ['rows per chart', 'Use a smaller data range for the chart.'],
};

export function checkLimit(limits: SheetLimits, key: keyof SheetLimits, actual: number) {
  const max = limits[key];
  if (max !== undefined && actual > max) {
    const [limit, action] = limitText[key];
    throw new OfficeError('invalid-range', `The spreadsheet exceeds the ${limit} limit (${max}). ${action}`);
  }
}

export function checkCellText(limits: SheetLimits, cell: Pick<SheetCell, 'value' | 'formula'>) {
  if (typeof cell.value === 'string') checkLimit(limits, 'cellChars', cell.value.length);
  checkLimit(limits, 'formulaChars', cell.formula?.length ?? 0);
}

export function checkWorksheet(limits: SheetLimits, sheet: Worksheet) {
  checkLimit(limits, 'rows', sheet.rows);
  checkLimit(limits, 'columns', sheet.columns);
  checkLimit(limits, 'cells', sheet.cells.length);
  for (const cell of sheet.cells) checkCellText(limits, cell);
}

export function checkWorksheets(limits: SheetLimits, worksheets: Worksheet[]) {
  checkLimit(limits, 'tabs', worksheets.length);
  for (const sheet of worksheets) checkWorksheet(limits, sheet);
}

/** Whether a limit can only be checked by reading the worksheets. The format's own size is always respected. */
export function limitsWorksheets({ tabs, rows = sheetLimits.rows, columns = sheetLimits.columns, cells, cellChars, formulaChars }: SheetLimits) {
  return rows < sheetLimits.rows || columns < sheetLimits.columns
    || [tabs, cells, cellChars, formulaChars].some(limit => limit !== undefined);
}

/** The cap measures serialized UTF-8 bytes, including non-ASCII text and JSON escapes. */
export function gridSize(grid: string | undefined) {
  return grid === undefined ? 0 : new TextEncoder().encode(grid).length;
}

export function sheetFormat({ name, mime }: { name: string; mime: string }): SheetFormat | undefined {
  if (mime === 'text/csv' || (mime === 'text/plain' && /\.csv$/iu.test(name))) return 'csv';
  if (mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return 'xlsx';
  return undefined;
}

export function checkCoordinates(row: number, column: number) {
  if (!Number.isInteger(row) || row < 0 || row >= 1_048_576) {
    throw new OfficeError('invalid-range', 'The cell is outside the spreadsheet row bounds.');
  }
  if (!Number.isInteger(column) || column < 0 || column >= 16_384) {
    throw new OfficeError('invalid-range', 'The cell is outside the spreadsheet column bounds.');
  }
}

export function checkSheetSize({ rows, columns }: { rows: number; columns: number }) {
  if (rows > 1_048_576 || columns > 16_384) {
    throw new OfficeError('invalid-range', 'The worksheet exceeds the spreadsheet format dimensions.');
  }
}
