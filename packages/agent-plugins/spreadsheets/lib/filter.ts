import { escape } from "arquero";
import { findColumn, indexed, takeRows, type Frame } from "./frame.js";
import type { Cell, Result } from "./types.js";
import { fail } from "./types.js";

const comparisons = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "notin", "contains", "isnull", "notnull"] as const;
type Comparison = (typeof comparisons)[number];

function typed(required: { type: string; value: unknown }): Cell {
  const { type, value } = required;
  if (type === "number" && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  if (type === "text" && typeof value === "number") return String(value);
  return typeof value === "string" || typeof value === "number" ? value : null;
}

function compare(required: { op: Comparison; cell: Cell; value: Cell | Cell[] }): boolean {
  const { op, cell, value } = required;
  if (op === "isnull") return cell === null;
  if (op === "notnull") return cell !== null;
  if (Array.isArray(value)) return (cell !== null && value.includes(cell)) === (op === "in");
  if (op === "eq") return cell === value;
  if (op === "ne") return cell !== value;
  if (cell === null || value === null) return false;
  return comparePresent(op, cell, value);
}

function comparePresent(op: Comparison, cell: string | number, value: string | number): boolean {
  if (op === "contains") return String(cell).toLowerCase().includes(String(value).toLowerCase());
  if (op === "gt") return cell > value;
  if (op === "gte") return cell >= value;
  return op === "lt" ? cell < value : cell <= value;
}

function filterValue(op: Comparison, value: unknown, type: string): Result<Cell | Cell[]> {
  if (op === "isnull" || op === "notnull") return { ok: true, value: null };
  if (op === "in" || op === "notin") {
    if (!Array.isArray(value) || value.length > 200) return fail({ code: "bad_filter", message: "Membership needs a list of up to 200 values." });
    return { ok: true, value: value.map(entry => typed({ type, value: entry })) };
  }
  if (value === undefined || Array.isArray(value)) return fail({ code: "bad_filter", message: "Filter needs a single value." });
  return { ok: true, value: typed({ type, value }) };
}

function condition(required: { frame: Frame; item: unknown }): Result<(index: number) => boolean> {
  const item = required.item as Record<string, unknown> | null;
  if (!item || typeof item !== "object") return fail({ code: "bad_filter", message: "Each filter is {\"column\": name, \"op\": ..., \"value\": ...}." });
  const column = findColumn({ frame: required.frame, name: item.column });
  if (!column.ok) return column;
  const op = item.op as Comparison;
  if (!comparisons.includes(op)) return fail({ code: "bad_filter", message: "Filter op must be one of " + comparisons.join(", ") + "." });
  const value = filterValue(op, item.value, column.value.type);
  if (!value.ok) return value;
  const cells = required.frame.data[column.value.id]!;
  return { ok: true, value: index => compare({ op, cell: cells[index] ?? null, value: value.value }) };
}

/** Keep rows where every condition holds (AND). */
export function filterStep(required: { frame: Frame; conditions: unknown }): Result<Frame> {
  if (!Array.isArray(required.conditions) || required.conditions.length === 0 || required.conditions.length > 20)
    return fail({ code: "bad_filter", message: "\"filter\" must be a list of 1 to 20 conditions." });
  const tests: ((index: number) => boolean)[] = [];
  for (const item of required.conditions) {
    const test = condition({ frame: required.frame, item });
    if (!test.ok) return test;
    tests.push(test.value);
  }
  // Arquero receives a local predicate over validated vectors, with no caller code.
  const indices = indexed(required.frame).filter(escape((row: { position: number }) => tests.every(test => test(row.position)))).array("position") as number[];
  return { ok: true, value: takeRows({ frame: required.frame, indices }) };
}
