import type { SheetResult, SheetTable } from './ports.js';

export interface WorkbookSqlQuery {
  table: SheetTable;
  sql: string;
  limit: number;
  offset?: number;
  signal: AbortSignal;
}

export interface WorkbookSqlEngine {
  query(input: WorkbookSqlQuery): Promise<SheetResult>;
}
