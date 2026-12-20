import { frameOf } from "./frame.js";
import type { LoadedTable } from "./loaded-table.js";
import type { Cell, Row } from "./types.js";

export interface ColumnSummary { name: string; type: "number" | "text"; filled: number; blank: number; distinct: number; min?: number; max?: number; mean?: number; top?: { value: string; count: number }[] }
export interface Description { table: string; rowCount: number; columns: ColumnSummary[]; sample: Row[]; sheet?: string; sheets?: string[] }

function numberSummary(required: { cells: Cell[] }) {
  let min = Infinity; let max = -Infinity; let sum = 0; let n = 0;
  for (const cell of required.cells) {
    if (typeof cell !== "number") continue;
    min = Math.min(min, cell); max = Math.max(max, cell); sum += cell; n++;
  }
  return n ? { min, max, mean: Number((sum / n).toPrecision(8)) } : {};
}

function topValues(required: { cells: Cell[] }) {
  const counts = new Map<string, number>();
  for (const cell of required.cells) if (cell !== null) counts.set(String(cell), (counts.get(String(cell)) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([value, count]) => ({ value: value.slice(0, 80), count }));
}

function sampleCell(cell: Cell): Cell {
  return typeof cell === "string" && cell.length > 120 ? cell.slice(0, 120) + "…" : cell;
}

/** Column names, types, fill, distinct counts, number ranges or top values, plus the first five rows.
 * @complexity O(rows x columns).
 */
export function describeTable(required: { loaded: LoadedTable }): Description {
  const { loaded } = required;
  const frame = frameOf({ loaded });
  const columns = frame.columns.map(column => {
    const cells = frame.data[column.id]!;
    const filled = cells.filter(cell => cell !== null).length;
    const summary: ColumnSummary = { name: column.name, type: column.type, filled, blank: cells.length - filled, distinct: new Set(cells.filter(cell => cell !== null)).size };
    return column.type === "number" ? { ...summary, ...numberSummary({ cells }) } : { ...summary, top: topValues({ cells }) };
  });
  const sample: Row[] = [];
  for (let i = 0; i < Math.min(5, loaded.rowCount); i++) {
    const row: Row = Object.create(null); // Headers are data, including names shared with object prototypes.
    for (const column of frame.columns) row[column.name] = sampleCell(frame.data[column.id]![i] ?? null);
    sample.push(row);
  }
  return { table: loaded.name, rowCount: loaded.rowCount, columns, sample, ...loaded.selection };
}
