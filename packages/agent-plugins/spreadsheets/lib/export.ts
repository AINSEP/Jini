import { setImmediate } from "node:timers/promises";
import { rowsOf } from "./frame.js";
import type { createSpreadsheetEngine } from "./engine.js";
import type { SheetRow, SheetValue } from "./ports.js";
import { defaultLimits, fail } from "./types.js";

const { maxRows, maxBytes } = defaultLimits;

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

export async function exportResult(engine: Engine, input: ExportOptions & { steps?: unknown }) {
  const result = engine.exportFrame({ ...input, steps: input.steps ?? [] });
  if (!result.ok) return result;
  const { frame, table } = result.value;
  // An explicit refusal prevents a partial file from looking like the complete dataset.
  if (frame.rowCount > maxRows) return fail({ code: "export_too_large", message: "Export is limited to 1,000,000 rows. Add a filter or limit." });
  return encodeRows({ rows: rowsOf(frame, 0, frame.rowCount), columns: frame.columns.map(column => column.name),
    name: input.fileName ?? table, format: input.format, signal: input.signal });
}

export async function exportSqlResult(engine: Engine, input: ExportOptions & { sql: string; signal: AbortSignal }) {
  const result = await engine.querySql({ ...input, limit: maxRows });
  if (!result.ok) return result;
  // A truncated SQL result cannot be downloaded as though it were the complete result.
  if (result.value.truncated) return fail({ code: "export_too_large", message: "SQL export is limited to 1,000,000 rows and 100 MiB. Refine the SQL query." });
  return encodeRows({ ...result.value, name: input.fileName ?? result.value.table, format: input.format, signal: input.signal });
}

async function encodeRows({ columns, rows, name, format, signal }: {
  columns: string[]; rows: Iterable<SheetRow>; name: string; format: "csv" | "json"; signal?: AbortSignal | undefined;
}) {
  const encoding = rowEncoding(format, columns);
  const chunks = [encoding.start];
  let bytes = Buffer.byteLength(encoding.start) + Buffer.byteLength(encoding.end);
  // Preserve the export-specific error contract when even the header is over budget.
  if (bytes > maxBytes) return exportBytesError();
  let rowCount = 0;
  for (const row of rows) {
    const record = encoding.record(row, rowCount);
    bytes += Buffer.byteLength(record);
    // The SQL adapter budgets JSON rows. Enforce the encoded file cap for both formats.
    if (bytes > maxBytes) return exportBytesError();
    chunks.push(record);
    rowCount++;
    // Large exports leave time for other calls and cancellation.
    if (rowCount % 1024 === 0) await setImmediate(undefined, { signal });
  }
  chunks.push(encoding.end);
  return { ok: true as const, value: { fileName: downloadName(name, format), mediaType: encoding.mediaType, data: chunks.join(""), rowCount } };
}

function rowEncoding(format: "csv" | "json", columns: string[]) {
  return format === "csv"
    ? { start: csvRecord(columns), end: "", mediaType: "text/csv", record: (row: SheetRow) => csvRecord(columns, row) }
    : { start: "[", end: "]", mediaType: "application/json", record: (row: SheetRow, index: number) => (index === 0 ? "" : ",") + JSON.stringify(row) };
}

function downloadName(name: string, format: "csv" | "json") {
  const suffix = "." + format;
  return name.toLowerCase().endsWith(suffix) ? name : name + suffix;
}

function exportBytesError() {
  return fail({ code: "export_too_large", message: "Export exceeds 100 MiB. Filter or select fewer columns." });
}
