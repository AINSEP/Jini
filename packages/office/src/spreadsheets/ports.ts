import type { SheetLimits } from './limits.js';

export type SheetFormat = 'csv' | 'xlsx';
export type SheetValue = string | number | boolean | null;

export interface SheetCell {
  row: number;
  column: number;
  value: SheetValue;
  formula?: string | undefined;
}

export interface Worksheet {
  name: string;
  rows: number;
  columns: number;
  cells: SheetCell[];
}

export type SheetDocument = {
  format: SheetFormat;
  worksheets: Worksheet[];
  grid?: string;
  /** An import may have left out the grid entirely, so there is no custom marker to read. */
  xlsxStylesOmitted?: true;
};

export interface SheetEdit extends SheetCell {
  sheet: string;
}

type WorkbookBytes = { bytes: Uint8Array; limits?: SheetLimits | undefined };

export interface SheetCodec {
  importWorkbook?(input: WorkbookBytes & { name: string; maxGridBytes?: number }): Promise<SheetDocument>;
  open(input: WorkbookBytes & { format: SheetFormat }): Promise<Worksheet[]>;
  save(input: WorkbookBytes & { format: SheetFormat; edits: SheetEdit[] }): Promise<Uint8Array>;
  result(input: { result: SheetResult }): Uint8Array;
}

export type ColumnType = 'VARCHAR' | 'DOUBLE' | 'BOOLEAN';
export interface SheetTable {
  columns: Array<{ name: string; type: ColumnType }>;
  rows: SheetValue[][];
}

export interface SheetResult {
  columns: string[];
  rows: SheetValue[][];
  truncated: boolean;
}

export type { WorkbookSqlEngine as SheetAnalysis } from './sql.js';
