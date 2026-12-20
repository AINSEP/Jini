import type { createSpreadsheetEngine } from "./engine.js";
import type { SheetRow, SheetValue } from "./ports.js";
import { fail, type Row } from "./types.js";

const maxRows = 5000;
const sqlSaveRows = 1000;
const maxBytes = 512 * 1024;

function csvCell(value: SheetValue): string {
  const raw = String(value ?? "");
  // Spreadsheet applications can interpret formula-shaped text when a CSV is opened.
  // Account for Unicode formatting characters and full-width markers as well.
  const safe = typeof value === "string" && /^[\s\p{Cf}]*[=+\-@＝＋－＠\t\r\n]/u.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

export function csvRecord(columns: string[], row?: SheetRow): string {
  return columns.map(column => csvCell(row ? row[column] ?? null : column)).join(",") + "\n";
}

type Engine = ReturnType<typeof createSpreadsheetEngine>;
type ExportOptions = Parameters<Engine["describe"]>[0] & { format: "csv" | "json"; fileName?: string; signal?: AbortSignal };

function bytesFor(format: ExportOptions["format"]) {
  return format === "csv"
    ? (columns: string[], row?: Row) => Buffer.byteLength(csvRecord(columns, row))
    : (_columns: string[], row?: Row) => row ? Buffer.byteLength(JSON.stringify(row)) + 1 : 1;
}

export function exportResult(engine: Engine, input: ExportOptions & { steps?: unknown }) {
  const measure = bytesFor(input.format);
  const result = engine.query({ ...input, steps: input.steps ?? [], resultRows: maxRows, budget: { maxBytes, measure } });
  // Preserve the export-specific error contract when even the header is over budget.
  if (!result.ok) return result.code === "output_too_large" ? exportBytesError() : result;
  const { columns, rows, rowCount, table: name, truncated } = result.value;
  // An explicit refusal prevents a partial file from looking like the complete dataset.
  if (rowCount > maxRows) return fail({ code: "export_too_large", message: "Export is limited to 5,000 rows. Add a filter or limit." });
  if (truncated) return exportBytesError();
  return payload({ columns, rows, name: input.fileName ?? name, format: input.format });
}

export async function exportSqlResult(engine: Engine, input: ExportOptions & { sql: string; signal: AbortSignal }) {
  const result = await engine.querySql({ ...input, limit: sqlSaveRows });
  if (!result.ok) return result;
  // A truncated SQL result cannot be downloaded as though it were the complete result.
  if (result.value.truncated) return fail({ code: "export_too_large", message: "SQL export is limited to 1,000 rows and 512 KiB. Refine the SQL query." });
  return payload({ ...result.value, name: input.fileName ?? result.value.table, format: input.format });
}

function payload({ columns, rows, name, format }: { columns: string[]; rows: SheetRow[]; name: string; format: "csv" | "json" }) {
  const data = format === "csv" ? csvRecord(columns) + rows.map(row => csvRecord(columns, row)).join("") : JSON.stringify(rows);
  // The SQL adapter budgets JSON rows. Enforce the encoded file cap for both formats.
  if (Buffer.byteLength(data) > maxBytes) return exportBytesError();
  const suffix = "." + format;
  const fileName = name.toLowerCase().endsWith(suffix) ? name : name + suffix;
  const mediaType = format === "csv" ? "text/csv" : "application/json";
  return { ok: true as const, value: { fileName, mediaType, data, rowCount: rows.length } };
}

function exportBytesError() {
  return fail({ code: "export_too_large", message: "Export exceeds 512 KiB. Filter or select fewer columns." });
}
