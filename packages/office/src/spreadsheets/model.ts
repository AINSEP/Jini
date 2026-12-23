import type { SheetDocument, SheetEdit, SheetValue } from './ports.js';

export type Matrix = (SheetValue | { formula: string })[][];
export interface SheetChart {
  sheet?: string | undefined;
  range: string;
  title: string;
  style: 'bar' | 'line' | 'area' | 'pie';
}

export interface SheetCellStyle {
  bold?: boolean | undefined; italic?: boolean | undefined; underline?: boolean | undefined; strikethrough?: boolean | undefined;
  fontSize?: number | undefined; fontFamily?: string | undefined; color?: string | undefined; background?: string | undefined;
  align?: 'left' | 'center' | 'right' | undefined; verticalAlign?: 'top' | 'middle' | 'bottom' | undefined; wrap?: boolean | undefined;
}

export type SheetGridSpan = { sheet: string; axis: 'row' | 'column'; action: 'insert' | 'delete'; from: number; to: number };
export type SheetGridCell = { row: number; column: number; value?: string | null | undefined; style?: string | null | undefined };
export type SheetGridAxis = { axis: 'row' | 'column'; index: number; data: string | null };
export type SheetGridRange = { startRow: number; startColumn: number; endRow: number; endColumn: number };
export type SheetGridChange = { sheet: string; cells: SheetGridCell[]; axes: SheetGridAxis[];
  merges?: { add: SheetGridRange[]; remove: SheetGridRange[] } | undefined;
  dimensions?: { rows: number; columns: number } | undefined;
  freeze?: string | null | undefined };
export type SheetGridPatch = { op: 'sheet.grid'; spans: SheetGridSpan[]; tabs: SheetGridChange[] };

export type SheetPatch =
  | SheetGridPatch
  | { op: 'sheet.capture'; grid: string; spans?: SheetGridSpan[] | undefined }
  | { op: 'sheet.edit'; edits: SheetEdit[] }
  | { op: 'sheet.set_range'; sheet?: string | undefined; range: string; values: Matrix }
  | { op: 'sheet.add_rows'; sheet?: string | undefined; values: Matrix }
  | { op: 'sheet.add_sheet'; name: string }
  | ({ op: 'sheet.add_chart' } & SheetChart)
  | { op: 'sheet.format'; sheet?: string | undefined; range: string; format?: 'currency' | 'number' | 'percent' | 'date' | 'general' | undefined;
    currency?: 'USD' | 'EUR' | 'GBP' | 'JPY' | 'CAD' | 'AUD' | undefined;
    style?: SheetCellStyle | undefined; merge?: boolean | undefined;
    columnWidth?: number | undefined; rowHeight?: number | undefined;
    hideColumns?: boolean | undefined; hideRows?: boolean | undefined;
    freeze?: { rows: number; columns: number } | undefined }
  | { op: 'sheet.manage_sheet'; action: 'rename' | 'delete' | 'move'; sheet?: string | undefined; name?: string | undefined;
    position?: number | undefined }
  /** Whole rows such as "2:5", or whole columns such as "B:D". */
  | { op: 'sheet.delete_rows'; sheet?: string | undefined; rows: string }
  | { op: 'sheet.delete_columns'; sheet?: string | undefined; columns: string }
  | { op: 'sheet.recalc' };

export interface WorkbookContent {
  kind: 'Spreadsheet';
  workbook: SheetDocument;
  charts: SheetChart[];
}

export interface WorkbookReveal {
  sheet: string;
  range: string;
}
