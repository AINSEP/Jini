import type { SheetDocument, SheetEdit, SheetValue } from './ports.js';

export type Matrix = (SheetValue | { formula: string })[][];
export interface SheetChart {
  sheet?: string | undefined;
  range: string;
  title: string;
  style: 'bar' | 'line' | 'area' | 'pie';
}

export type SheetPatch =
  | { op: 'sheet.capture'; grid: string }
  | { op: 'sheet.edit'; edits: SheetEdit[] }
  | { op: 'sheet.set_range'; sheet?: string | undefined; range: string; values: Matrix }
  | { op: 'sheet.add_rows'; sheet?: string | undefined; values: Matrix }
  | { op: 'sheet.add_sheet'; name: string }
  | ({ op: 'sheet.add_chart' } & SheetChart)
  | { op: 'sheet.format'; sheet?: string | undefined; range: string; format: 'currency' | 'number' | 'percent' | 'date' | 'general';
    currency?: 'USD' | 'EUR' | 'GBP' | 'JPY' | 'CAD' | 'AUD' | undefined }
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
