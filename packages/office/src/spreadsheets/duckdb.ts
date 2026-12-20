import { createDuckDbAnalysis } from '@jini-ai/agent-plugins/spreadsheets/duckdb';
import type { SheetTable as VectorTable } from '@jini-ai/agent-plugins/spreadsheets/analysis';
import type { SheetAnalysis, SheetTable } from './ports.js';

function vectors(table: SheetTable): VectorTable {
  const columns = table.columns.map(({ name, type }, index) => ({
    id: String(index), name, type: type === 'DOUBLE' ? 'number' as const : 'text' as const,
    ...(type === 'BOOLEAN' ? { sqlType: 'BOOLEAN' as const } : {}),
  }));
  const data = Object.fromEntries(columns.map(({ id }, index) => [id, table.rows.map(row => row[index] ?? null)]));
  return { columns, data, rowCount: table.rows.length };
}

export function createWorkbookDuckDbAnalysis(): SheetAnalysis {
  const analysis = createDuckDbAnalysis();
  return { async query({ table, sql, limit, signal }) {
    const result = await analysis.query({ table: vectors(table), query: sql, limit, signal });
    if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
    const { columns, rows, truncated } = result.value;
    return { columns, rows: rows.map(row => columns.map(column => row[column] ?? null)), truncated };
  } };
}
