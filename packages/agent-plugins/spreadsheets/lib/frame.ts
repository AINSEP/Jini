import { table } from "arquero";
import type { SheetTable } from "./ports.js";
import type { ColumnInfo, LoadedTable } from "./loaded-table.js";
import type { Cell, Result, Row } from "./types.js";
import { fail } from "./types.js";

/** Working copy of a table while a recipe runs: plain column arrays keyed by internal id. */
export interface Frame extends SheetTable { nextId: number }

export function frameOf(required: { loaded: LoadedTable }): Frame {
  const { loaded } = required;
  const data: Record<string, Cell[]> = {};
  for (const column of loaded.columns) data[column.id] = loaded.table.array(column.id) as Cell[];
  return { columns: loaded.columns, data, rowCount: loaded.rowCount, nextId: loaded.columns.length };
}

/** Find a column by exact name, then by unique case-insensitive name. */
export function findColumn(required: { frame: Frame; name: unknown }): Result<ColumnInfo> {
  const { frame, name } = required;
  if (typeof name !== "string") return fail({ code: "bad_column", message: "A column name must be text." });
  const exact = frame.columns.find(column => column.name === name);
  if (exact) return { ok: true, value: exact };
  const loose = frame.columns.filter(column => column.name.toLowerCase() === name.toLowerCase());
  if (loose.length === 1) return { ok: true, value: loose[0]! };
  return fail({ code: "unknown_column", message: "No column named \"" + name + "\". Columns: " + frame.columns.map(column => column.name).join(", ") + "." });
}

export function newId(required: { frame: Frame }): string { return "n" + required.frame.nextId++; }

/** Keep only the listed row positions, in that order. */
export function takeRows(required: { frame: Frame; indices: readonly number[] }): Frame {
  const { frame, indices } = required;
  const data: Record<string, Cell[]> = {};
  for (const column of frame.columns) {
    const source = frame.data[column.id]!;
    data[column.id] = indices.map(index => source[index] ?? null);
  }
  return { ...frame, data, rowCount: indices.length };
}

function clean(required: { value: Cell | undefined }): Cell {
  const { value } = required;
  if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) return null;
  return typeof value === "number" ? Number(value.toPrecision(12)) : value;
}

/** Convert up to maxRows rows to objects keyed by the user-visible column names. */
export interface RowBudget {
  maxBytes: number;
  measure: (columns: string[], row?: Row) => number;
}

export function frameRows(required: { frame: Frame; maxRows: number; offset?: number; budget: RowBudget }): Row[] {
  const { frame, budget } = required;
  const columns = frame.columns.map(column => column.name);
  let remaining = budget.maxBytes - budget.measure(columns);
  const offset = required.offset ?? 0;
  const end = Math.min(frame.rowCount, offset + required.maxRows);
  const rows: Row[] = [];
  for (let i = offset; i < end; i++) {
    const row: Row = Object.create(null); // Uploaded headers can name properties such as __proto__.
    for (const column of frame.columns) row[column.name] = clean({ value: frame.data[column.id]![i] });
    remaining -= budget.measure(columns, row);
    // Repeated join values can expand a small input substantially. Stop before retaining the row.
    if (remaining < 0 && (rows.length > 0 || required.offset === undefined)) break;
    rows.push(row);
  }
  return rows;
}

/** Reify row positions for Arquero verbs that use a safe, locally generated index. */
export function indexed(frame: Frame) {
  return table({ position: Array.from({ length: frame.rowCount }, (_, index) => index) });
}
