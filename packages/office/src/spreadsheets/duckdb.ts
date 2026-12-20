import type { SheetAnalysis, SheetTable, SheetValue } from './ports.js';

interface DuckDbTable {
  columns: { id: string; name: string; type: 'number' | 'text'; sqlType?: 'BOOLEAN' }[];
  data: Record<string, SheetValue[]>;
  rowCount: number;
}

type DuckDbResult =
  | { ok: true; value: { columns: string[]; rows: Record<string, SheetValue>[]; truncated: boolean } }
  | { ok: false; code: string; message: string };

export interface WorkbookDuckDb {
  query(input: { table: DuckDbTable; query: string; office?: true; limit: number; signal: AbortSignal }): Promise<DuckDbResult>;
}

function vectors(table: SheetTable): DuckDbTable {
  const columns = table.columns.map(({ name, type }, index) => ({
    id: String(index), name, type: type === 'DOUBLE' ? 'number' as const : 'text' as const,
    ...(type === 'BOOLEAN' ? { sqlType: 'BOOLEAN' as const } : {}),
  }));
  const data = Object.fromEntries(columns.map(({ id }, index) => [id, table.rows.map(row => row[index] ?? null)]));
  return { columns, data, rowCount: table.rows.length };
}

export function createWorkbookDuckDbAnalysis(analysis: WorkbookDuckDb): SheetAnalysis {
  return { async query({ table, sql, limit, signal }) {
    const result = await analysis.query({ table: vectors(table), query: sql, office: true, limit, signal });
    if (!result.ok) throw Object.assign(new Error(result.message), { code: result.code });
    const { columns, rows, truncated } = result.value;
    return { columns, rows: rows.map(row => columns.map(column => row[column] ?? null)), truncated };
  } };
}
