import { jsonRows, workbookRows } from "./formats.js";
import { describeTable } from "./describe.js";
import { loadMatrix, loadTable, type LoadedTable } from "./loaded-table.js";
import type { RowBudget } from "./frame.js";
import { runQuery } from "./query.js";
import type { Limits, Result } from "./types.js";
import { defaultLimits, fail } from "./types.js";

const nameShape = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/;

function pick(required: { tables: Map<string, LoadedTable>; table?: string | undefined }): Result<LoadedTable> {
  const { tables } = required;
  if (required.table === undefined) {
    if (tables.size === 1) return { ok: true as const, value: [...tables.values()][0]! };
    return fail({ code: "which_table", message: tables.size ? "Say which table: " + [...tables.keys()].join(", ") + "." : "No table is loaded. Load a spreadsheet first." });
  }
  const found = tables.get(required.table);
  return found ? { ok: true as const, value: found } : fail({ code: "no_table", message: "No table named \"" + required.table + "\". Loaded: " + ([...tables.keys()].join(", ") || "none") + "." });
}

export function createSpreadsheetEngine(required: { limits?: Partial<Limits> }) {
  const limits: Limits = { ...defaultLimits, ...required.limits };
  const tables = new Map<string, LoadedTable>();
  return {
    async load({ name, bytes, fileName }: { name: string; bytes: Buffer; fileName: string }) {
      if (!nameShape.test(name)) return fail({ code: "bad_name", message: "Table name: letters, digits, space, _ . - only, up to 60 characters." });
      if (!tables.has(name) && tables.size >= limits.maxTables) return fail({ code: "too_many_tables", message: "Already " + limits.maxTables + " tables loaded. Reuse a name to replace one." });
      const loaded = await parseFile({ name, bytes, fileName, limits });
      if (!loaded.ok) return loaded;
      // An asynchronous XLSX load can finish after another load fills the final slot.
      if (!tables.has(name) && tables.size >= limits.maxTables) return fail({ code: "too_many_tables", message: "Reuse a table name to replace one." });
      tables.delete(name);
      tables.set(name, loaded.value);
      return { ok: true as const, value: { table: name, rowCount: loaded.value.rowCount, columns: loaded.value.columns.map(column => ({ name: column.name, type: column.type })) } };
    },
    describe({ table }: { table?: string | undefined }) {
      const loaded = pick({ tables, table });
      return loaded.ok ? { ok: true as const, value: describeTable({ loaded: loaded.value }) } : loaded;
    },
    query({ table, steps, resultRows = limits.resultRows, ...output }: { table?: string | undefined; steps: unknown; resultRows?: number; budget?: RowBudget }) {
      const loaded = pick({ tables, table });
      if (!loaded.ok) return loaded;
      const result = runQuery({ loaded: loaded.value, steps, resultRows, ...output, tables, maxRows: limits.maxRows, maxColumns: limits.maxColumns });
      return result.ok ? { ok: true as const, value: { table: loaded.value.name, ...result.value } } : result;
    },
    tables: () => [...tables.values()].map(loaded => ({ name: loaded.name, rowCount: loaded.rowCount })),
  };
}

async function parseFile(input: { name: string; bytes: Buffer; fileName: string; limits: Limits }): Promise<Result<LoadedTable>> {
  const { bytes, fileName, limits } = input;
  // Check compressed input before invoking a format parser.
  if (bytes.length > limits.maxBytes) return fail({ code: "too_large", message: "The file exceeds the 4 MiB limit." });
  try {
    if (/\.xlsx$/i.test(fileName)) {
      const parsed = await workbookRows(bytes, limits);
      return parsed.ok ? loadMatrix({ ...input, matrix: parsed.value }) : parsed;
    }
    const text = decodeText(bytes);
    if (/\.json$/i.test(fileName)) {
      const parsed = jsonRows(text.replace(/^\uFEFF/, ""), limits);
      return parsed.ok ? loadMatrix({ ...input, matrix: parsed.value }) : parsed;
    }
    if (/\.(csv|tsv)$/i.test(fileName)) return loadTable({ ...input, text });
    return fail({ code: "bad_format", message: "Use CSV, TSV, XLSX or JSON." });
  } catch {
    // Parser exceptions can include XML, ZIP or JSON excerpts from the private attachment.
    return fail({ code: "bad_file", message: "The attachment could not be parsed as its declared format." });
  }
}

function decodeText(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Spreadsheet applications also export Windows-1252 delimited files.
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
