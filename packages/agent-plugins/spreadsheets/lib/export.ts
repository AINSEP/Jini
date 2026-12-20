import type { createSpreadsheetEngine } from "./engine.js";
import { fail, type Cell, type Row } from "./types.js";

const maxRows = 5000;
const maxBytes = 512 * 1024;

function csvCell(value: Cell): string {
  const raw = String(value ?? "");
  // Spreadsheet importers recognize formula markers after whitespace or Unicode formatting characters.
  const safe = typeof value === "string" && /^[\s\p{Cf}]*[=+\-@＝＋－＠\t\r\n]/u.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

export function csvRecord(columns: string[], row?: Row): string {
  return columns.map(column => csvCell(row ? row[column] ?? null : column)).join(",") + "\n";
}

export function exportResult(engine: ReturnType<typeof createSpreadsheetEngine>, input: { table?: string; steps?: unknown; format: "csv" | "json" }) {
  const { format } = input;
  const measure = format === "csv"
    ? (columns: string[], row?: Row) => Buffer.byteLength(csvRecord(columns, row))
    : (_columns: string[], row?: Row) => row ? Buffer.byteLength(JSON.stringify(row)) + 1 : 1;
  const result = engine.query({ ...input, steps: input.steps ?? [], resultRows: maxRows, budget: { maxBytes, measure } });
  if (!result.ok) {
    // Preserve the export-specific error contract when even the header is over budget.
    if (result.code === "output_too_large") return exportBytesError();
    return result;
  }
  const { columns, rows, rowCount, table: name, truncated } = result.value;
  // An explicit refusal prevents a partial file from looking like the complete dataset.
  if (rowCount > maxRows) return fail({ code: "export_too_large", message: "Export is limited to 5,000 rows. Add a filter or limit." });
  if (truncated) return exportBytesError();
  const data = format === "csv" ? csvRecord(columns) + rows.map(row => csvRecord(columns, row)).join("") : JSON.stringify(rows);
  const mediaType = format === "csv" ? "text/csv" : "application/json";
  return { ok: true as const, value: { fileName: name + "." + format, mediaType, data, rowCount } };
}

function exportBytesError() {
  return fail({ code: "export_too_large", message: "Export exceeds 512 KiB. Filter or select fewer columns." });
}
