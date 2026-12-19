import type { DomainModel } from './model.js';
import { isNonArrayRecord } from '../records.js';

export type TableCell = string | number | boolean | null;
export type TableColumnType = 'string' | 'number' | 'boolean' | 'null' | 'mixed';

export interface TableData extends DomainModel {
  readonly schemaVersion: 1;
  readonly columns: readonly { readonly name: string; readonly type: TableColumnType }[];
  readonly rows: readonly (readonly TableCell[])[];
  readonly truncated: boolean;
  readonly sourceRef?: string;
}

export interface TableLimits {
  readonly maxRows?: number;
  /** Total data cells, including null padding. Headers do not count. */
  readonly maxCells?: number;
  readonly sourceRef?: string;
}

function budget(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Table limits must be non-negative safe integers.');
  return value;
}

function literal(text: string): string {
  return /^\s*[=+@-]/.test(text) ? `'${text}` : text;
}

function cell(value: unknown): TableCell {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'object') return literal(JSON.stringify(value) ?? '');
  return literal(String(value));
}

function columnType(current: TableColumnType, value: TableCell): TableColumnType {
  if (value === null) return current;
  const type = typeof value === 'string' ? 'string' : typeof value === 'boolean' ? 'boolean' : 'number';
  return current === 'null' || current === type ? type : 'mixed';
}

function asRecord(value: unknown): Record<string, unknown> {
  const holder = { value };
  return isNonArrayRecord(holder) ? holder.value : holder;
}

function collectNewColumns(record: Record<string, unknown>, keys: ReadonlySet<string>, width: number) {
  const added: string[] = [];
  for (const key in record) {
    if (!Object.hasOwn(record, key) || keys.has(key)) continue;
    if (keys.size + added.length === width) return { added, overflowed: true };
    added.push(key);
  }
  return { added, overflowed: false };
}

function collectTablePrefix(items: readonly unknown[], maxRows: number, maxCells: number) {
  const records: Record<string, unknown>[] = [];
  const keys = new Set<string>();
  for (let index = 0; index < items.length; index++) {
    const next = index + 1;
    const width = Math.floor(maxCells / next);
    if (next > maxRows || width === 0 || keys.size > width) break;
    const record = asRecord(items[index]);
    const { added, overflowed } = collectNewColumns(record, keys, width);
    if (overflowed && records.length > 0) return { records, keys, overflowed };
    for (const key of added) keys.add(key);
    records.push(record);
    if (overflowed) return { records, keys, overflowed };
  }
  return { records, keys, overflowed: false };
}

/**
 * Normalize a JSON tool value. Keep a rectangular prefix in first-seen key order.
 * Adding a column also consumes padding in every earlier row. Stop before a row
 * that would exceed the budget, clipping columns only for an oversized first row.
 */
export function toTableData(value: unknown, limits: TableLimits = {}): TableData {
  const maxRows = budget(limits.maxRows ?? 1_000);
  const maxCells = budget(limits.maxCells ?? 10_000);
  const items: readonly unknown[] = Array.isArray(value) ? value : [value];
  const { records, keys, overflowed } = collectTablePrefix(items, maxRows, maxCells);
  const names = [...keys];
  const columns = names.map(name => ({ name: literal(name), type: 'null' as TableColumnType }));
  const rows = records.map(record => names.map((name, index) => {
    const value = Object.hasOwn(record, name) ? cell(record[name]) : null;
    const column = columns[index]!;
    column.type = columnType(column.type, value);
    return value;
  }));
  return {
    schemaVersion: 1, columns, rows, truncated: overflowed || records.length < items.length,
    ...(limits.sourceRef === undefined ? {} : { sourceRef: limits.sourceRef }),
  };
}
