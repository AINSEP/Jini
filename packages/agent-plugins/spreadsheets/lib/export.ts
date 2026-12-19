import { table } from "arquero";
import type { createSpreadsheetEngine } from "./engine.js";
import { fail, type Cell } from "./types.js";

const maxRows = 5000;
const maxBytes = 512 * 1024;

function safeCsvCell(value: Cell): Cell {
  // Spreadsheet applications can interpret formula-shaped text when a CSV is opened.
  return typeof value === "string" && /^(?:\s*[=+\-@]|[\t\r\n])/.test(value) ? "'" + value : value;
}

function csv(columns: string[], rows: Record<string, Cell>[]): string {
  const keys = columns.map((_, index) => "c" + index);
  const header = Object.fromEntries(keys.map((key, index) => [key, [safeCsvCell(columns[index]!)]]));
  const data = Object.fromEntries(keys.map((key, index) => [key, rows.map(row => safeCsvCell(row[columns[index]!]!))]));
  return table(header).concat(table(data)).toCSV({ header: false });
}

export function exportResult(engine: ReturnType<typeof createSpreadsheetEngine>, input: { table?: string; steps?: unknown; format: "csv" | "json" }) {
  const { format } = input;
  const result = engine.query({ ...input, steps: input.steps ?? [], resultRows: maxRows });
  if (!result.ok) return result;
  const { columns, rows, rowCount, table: name, truncated } = result.value;
  // An explicit refusal prevents a partial file from looking like the complete dataset.
  if (truncated) return fail({ code: "export_too_large", message: "Export is limited to 5,000 rows. Add a filter or limit." });
  const data = format === "csv" ? csv(columns, rows) : JSON.stringify(rows);
  if (Buffer.byteLength(data) > maxBytes) return fail({ code: "export_too_large", message: "Export exceeds 512 KiB. Filter or select fewer columns." });
  const fileName = name + "." + format;
  const mediaType = format === "csv" ? "text/csv" : "application/json";
  return { ok: true as const, value: { fileName, mediaType, data, rowCount } };
}
