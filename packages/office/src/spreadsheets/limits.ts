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
}

export const sheetLimits = {
  rows: 1_048_576,
  columns: 16_384,
  gridBytes: 6_000_000,
} as const satisfies SheetLimits;

export function checkLimit(limits: SheetLimits, key: keyof SheetLimits, actual: number) {
  const max = limits[key];
  if (max !== undefined && actual > max) {
    throw new OfficeError('invalid-range', `Spreadsheet limit ${key} (${max}) exceeded. Raise sheetLimits.${key} in the host settings.`);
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
