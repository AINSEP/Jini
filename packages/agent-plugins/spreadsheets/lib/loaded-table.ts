import * as aq from "arquero";
import type { ColumnTable } from "arquero";
import { detectDelimiter, parseDelimited } from "./csv.js";
import type { Cell, ColumnType, Limits, Result } from "./types.js";
import { fail } from "./types.js";

/** One column: the name the user sees, the internal id used in generated expressions, and its type. */
export interface ColumnInfo { name: string; id: string; type: ColumnType }
export interface WorksheetSelection { sheet: string; sheets: string[] }
export interface LoadedTable { name: string; columns: ColumnInfo[]; table: ColumnTable; rowCount: number; selection?: WorksheetSelection }

const numberPattern = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const leadingZeroId = /^[-+]?0\d/;

export function uniqueNames(required: { header: string[] }): string[] {
  const seen = new Set<string>();
  return required.header.map((raw, index) => {
    const base = raw.trim() || "column_" + (index + 1);
    let name = base;
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = base + "_" + n;
    seen.add(name.toLowerCase());
    return name;
  });
}

function columnType(required: { values: string[] }): ColumnType {
  let any = false;
  for (const raw of required.values) {
    const value = raw.trim();
    if (value === "") continue;
    if (!numberPattern.test(value) || leadingZeroId.test(value) || !Number.isFinite(Number(value))) return "text";
    any = true;
  }
  return any ? "number" : "text";
}

function columnValues(required: { values: string[]; type: ColumnType }): Cell[] {
  return required.values.map(raw => {
    const value = raw.trim();
    if (value === "") return null;
    return required.type === "number" ? Number(value) : raw;
  });
}

/** Build a typed Arquero table with internal IDs independent of uploaded column names. */
export function loadMatrix(required: { name: string; matrix: string[][]; limits: Limits }): Result<LoadedTable> {
  const { limits, matrix } = required;
  const [header, ...body] = matrix;
  if (!header || header.length === 0 || body.length === 0) return fail({ code: "empty", message: "The file needs a header row and at least one data row." });
  if (header.length > limits.maxColumns) return fail({ code: "too_many_columns", message: "The file has more than " + limits.maxColumns + " columns." });
  // Column metadata is repeated in profiles and query rows.
  if (header.some(name => name.length > 256)) return fail({ code: "bad_header", message: "Column names may contain up to 256 characters." });
  const names = uniqueNames({ header });
  const columns: ColumnInfo[] = [];
  const data: Record<string, Cell[]> = {};
  names.forEach((name, index) => {
    const raw = body.map(row => row[index] ?? "");
    const type = columnType({ values: raw });
    const id = "c" + index;
    columns.push({ name, id, type });
    data[id] = columnValues({ values: raw, type });
  });
  return { ok: true, value: { name: required.name, columns, table: aq.table(data), rowCount: body.length } };
}

export function loadTable(required: { name: string; text: string; fileName?: string; limits: Limits }): Result<LoadedTable> {
  const { text, limits } = required;
  // Enforce the byte limit for multibyte text as well as ASCII.
  if (Buffer.byteLength(text) > limits.maxBytes) return fail({ code: "too_large", message: "The file exceeds the byte limit." });
  const parsed = parseDelimited({ text, delimiter: detectDelimiter({ text, name: required.fileName }), maxRows: limits.maxRows, maxColumns: limits.maxColumns });
  return parsed.ok ? loadMatrix({ ...required, matrix: parsed.value }) : parsed;
}
