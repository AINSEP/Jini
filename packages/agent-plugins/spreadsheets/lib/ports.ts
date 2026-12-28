import type { Cell, ColumnType, Result } from "./types.js";

export type SheetValue = Cell | boolean;
export type SheetRow = Record<string, SheetValue>;

export interface SheetColumn { id: string; name: string; type: ColumnType }

/** Column vectors keyed by opaque IDs keep worksheet headers separate from program identifiers. */
export interface SheetTable {
  columns: SheetColumn[];
  data: Record<string, Cell[]>;
  rowCount: number;
}

export interface SheetResult {
  columns: string[];
  rows: SheetRow[];
  truncated: boolean;
  nextOffset?: number;
}

/** Execute a bounded, read-only query over a decoded worksheet. */
export interface TableQueryEngine<Query, Output extends SheetResult = SheetResult> {
  query: (input: { table: SheetTable; query: Query; limit: number; offset?: number; signal: AbortSignal }) =>
    Result<Output> | Promise<Result<Output>>;
}

/** Compatibility name for existing spreadsheet adapters. */
export type SheetAnalysis<Query, Output extends SheetResult = SheetResult> = TableQueryEngine<Query, Output>;
