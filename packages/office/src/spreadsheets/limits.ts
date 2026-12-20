import type { SheetFormat } from './ports.js';
import { OfficeError } from '../core/errors.js';
export const sheetLimits = {
  bytes: 12 * 1024 * 1024,
  workbookBytes: 48 * 1024 * 1024,
  sheets: 20,
  rows: 50_000,
  columns: 256,
  cells: 200_000,
  cellChars: 32_767,
  formulaChars: 8_192,
  queryRows: 10_000,
  saveRows: 10_000,
  sqlChars: 8_000,
} as const;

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
