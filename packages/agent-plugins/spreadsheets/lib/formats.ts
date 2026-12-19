import { fitsWorkbookBudget } from "./workbook-size.js";
// Use the pinned document reader without pulling the unused streaming XLSX stack into the payload.
import Workbook from "exceljs/lib/doc/workbook.js";
import { fail, type Limits, type Result } from "./types.js";

type Matrix = string[][];

function textCell(value: unknown): string {
  // Read formula results already present in the workbook. Import never calculates a formula.
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object" && "result" in value) return textCell(value.result);
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function jsonRows(text: string, limits: Limits): Result<Matrix> {
  const records: unknown = JSON.parse(text);
  // A flat array supplies stable row order and makes absent properties blank cells.
  if (!Array.isArray(records) || records.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
    return fail({ code: "bad_json", message: "Use a JSON array of row objects." });
  }
  if (records.length > limits.maxRows) return fail({ code: "too_many_rows", message: "The file has too many rows." });
  const header = new Set<string>();
  for (const record of records) {
    Object.keys(record).forEach(key => header.add(key));
    // Refuse wide input before projecting sparse records into a dense matrix.
    if (header.size > limits.maxColumns) return fail({ code: "too_many_columns", message: "The file has too many columns." });
  }
  const names = [...header];
  return { ok: true, value: [names, ...records.map(record => names.map(name => textCell(Object.hasOwn(record, name) ? record[name] : null)))] };
}

export async function workbookRows(bytes: Buffer, limits: Limits): Promise<Result<Matrix>> {
  // XLSX is a ZIP archive with XML expansion independent of attachment size.
  if (!(await fitsWorkbookBudget(bytes, 16 * 1024 * 1024))) return fail({ code: "too_large", message: "The expanded workbook exceeds the XLSX limits." });
  const workbook = new Workbook();
  await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const sheet = workbook.worksheets[0];
  // Bounds apply to the addressed grid, including sparse cells with large row or column indices.
  if (!sheet) return fail({ code: "empty", message: "The workbook has no worksheets." });
  if (sheet.rowCount > limits.maxRows + 1) return fail({ code: "too_many_rows", message: "The worksheet has too many rows." });
  if (sheet.columnCount > limits.maxColumns) return fail({ code: "too_many_columns", message: "The worksheet has too many columns." });
  const rows: Matrix = [];
  sheet.eachRow(row => {
    rows.push(Array.from({ length: sheet.columnCount }, (_, index) => textCell(row.getCell(index + 1).value)));
  });
  return { ok: true, value: rows };
}
