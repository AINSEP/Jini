import { requireWithin } from './limits.js';

export type SpreadsheetValue = string | number | boolean | Date | null;
export type SpreadsheetError = { readonly error: '#N/A' | '#REF!' | '#NAME?' | '#DIV/0!' | '#NULL!' | '#VALUE!' | '#NUM!' };

export interface XlsxCell {
  /** Zero-based worksheet coordinates. */
  readonly row: number;
  readonly column: number;
  readonly value: SpreadsheetValue | SpreadsheetError;
  /** An Excel expression, including its leading equals sign. */
  readonly formula?: string;
  /** The reference of an array formula, when the cell is its master. */
  readonly formulaRange?: string;
  /** Optional Excel number format code. */
  readonly numberFormat?: string;
}

export interface XlsxSheet {
  readonly name: string;
  /** The number of rows and columns available to the sparse cells. */
  readonly rows: number;
  readonly columns: number;
  readonly cells: readonly XlsxCell[];
}

export const spreadsheetLimits = {
  maxSheets: 20,
  maxRows: 50_000,
  maxColumns: 256,
  maxCells: 200_000,
  maxCellChars: 32_767,
  maxFormulaChars: 8_192,
  maxOutputBytes: 12 * 1024 * 1024,
};

export function checkCellLengths({ value, formula }: Pick<XlsxCell, 'value' | 'formula'>): void {
  // XLSX stores strings and formulas in XML, and Excel caps both independently.
  if (typeof value === 'string') {
    requireWithin({ count: value.length, max: spreadsheetLimits.maxCellChars, message: 'A spreadsheet cell exceeds the text length limit.' });
  }
  requireWithin({ count: formula?.length ?? 0, max: spreadsheetLimits.maxFormulaChars, message: 'An Excel formula exceeds the formula length limit.' });
}
