import type { ColumnType, SheetTable, SheetValue, Worksheet } from './ports.js';

function columnType({ values }: { values: SheetValue[] }): ColumnType {
  if (values.length && values.every((value) => typeof value === 'number')) return 'DOUBLE';
  if (values.length && values.every((value) => typeof value === 'boolean')) return 'BOOLEAN';
  return 'VARCHAR';
}

function columnName({ value, index, used }: { value: SheetValue; index: number; used: Set<string> }) {
  const base = String(value ?? '').replace(/[\u0000-\u001f]/gu, ' ').trim().slice(0, 96) || `column_${index + 1}`;
  let unique = base;
  for (let i = 2; used.has(unique.toLowerCase()); i++) unique = `${base}_${i}`;
  used.add(unique.toLowerCase());
  return unique;
}

function csvType({ values }: { values: SheetValue[] }): ColumnType {
  if (!values.length) return 'VARCHAR';
  if (values.every((value) => /^(true|false)$/iu.test(String(value)))) return 'BOOLEAN';
  const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/iu;
  if (values.every((value) => number.test(String(value)) && Math.abs(Number(value)) <= Number.MAX_SAFE_INTEGER)) return 'DOUBLE';
  return 'VARCHAR';
}

function coerced({ value, type }: { value: SheetValue; type: ColumnType }): SheetValue {
  if (value === null || value === '') return null;
  if (type === 'DOUBLE') return Number(value);
  if (type === 'BOOLEAN') return String(value).toLowerCase() === 'true';
  return String(value);
}

export function sheetTable({ sheet, csv }: { sheet: Worksheet; csv: boolean }): SheetTable {
  const width = Math.max(1, sheet.columns);
  const rows: SheetValue[][] = Array.from({ length: sheet.rows }, () => Array<SheetValue>(width).fill(null));
  for (const cell of sheet.cells) rows[cell.row]![cell.column] = cell.value;
  const headers = rows.shift() ?? [];
  const used = new Set<string>();
  const columns = Array.from({ length: width }, (_, index) => {
    const name = columnName({ value: headers[index] ?? null, index, used });
    const values = rows.map((row) => row[index]!).filter((value) => value !== null && value !== '');
    const type = csv ? csvType({ values }) : columnType({ values });
    return { name, type };
  });
  return { columns, rows: rows.map((row) => row.map((value, i) => coerced({ value, type: columns[i]!.type }))) };
}
