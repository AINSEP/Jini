import { Worker } from "node:worker_threads";
import { table } from "arquero";
import type { WorkerInput, WorkerTable } from "./import-worker.js";
import { describeTable } from "./describe.js";
import { loadTable, type LoadedTable } from "./loaded-table.js";
import { frameOf, type RowBudget } from "./frame.js";
import { rankColumns } from "./signals.js";
import type { TableQueryEngine } from "./ports.js";
export type { SheetAnalysis, SheetResult, SheetRow, SheetTable, SheetValue, TableQueryEngine } from "./ports.js";
import { recipeFrame, runQuery } from "./query.js";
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

type Recipe = Pick<Parameters<typeof runQuery>[0], "steps" | "budget" | "tables" | "maxRows" | "maxColumns" | "offset">;

export function createArqueroAnalysis() {
  return { query: ({ table, query, limit, offset, signal }) => {
    signal.throwIfAborted();
    // Prefer the port's pagination argument and preserve recipes that included an offset.
    return runQuery({ table, ...query, resultRows: limit, ...(offset === undefined ? {} : { offset }) });
  } } satisfies TableQueryEngine<Recipe>;
}

type AttachmentInput = { name: string; bytes: Buffer; fileName: string; sheet?: string | undefined };
type Selection = { table?: string | undefined; source?: LoadedTable };

export function createSpreadsheetEngine(required: { limits?: Partial<Limits>; sqlAnalysis?: TableQueryEngine<string> }) {
  const limits: Limits = { ...defaultLimits, ...required.limits };
  const tables = new Map<string, LoadedTable>();
  const analysis = createArqueroAnalysis();
  const select = (selection: Selection): Result<LoadedTable> =>
    selection.source ? { ok: true, value: selection.source } : pick({ tables, table: selection.table });
  return {
    maxAttachmentBytes: limits.maxBytes,
    open: (source: AttachmentInput) => parseFile({ ...source, limits }),
    async load({ name, ...source }: AttachmentInput) {
      if (!nameShape.test(name)) return fail({ code: "bad_name", message: "Table name: letters, digits, space, _ . - only, up to 60 characters." });
      if (!tables.has(name) && tables.size >= limits.maxTables) return fail({ code: "too_many_tables", message: "Already " + limits.maxTables + " tables loaded. Reuse a name to replace one." });
      const loaded = await parseFile({ name, ...source, limits });
      if (!loaded.ok) return loaded;
      // An asynchronous XLSX load can finish after another load fills the final slot.
      if (!tables.has(name) && tables.size >= limits.maxTables) return fail({ code: "too_many_tables", message: "Reuse a table name to replace one." });
      tables.delete(name);
      tables.set(name, loaded.value);
      return { ok: true as const, value: { table: name, rowCount: loaded.value.rowCount, columns: loaded.value.columns.map(column => ({ name: column.name, type: column.type })) } };
    },
    describe(selection: Selection) {
      const loaded = select(selection);
      return loaded.ok ? { ok: true as const, value: describeTable({ loaded: loaded.value }) } : loaded;
    },
    async signals({ target, positive, signal = new AbortController().signal, ...selection }: Selection & {
      target: string; positive?: string | undefined; signal?: AbortSignal;
    }) {
      const loaded = select(selection);
      return loaded.ok ? rankColumns({ loaded: loaded.value, target, positive, signal }) : loaded;
    },
    query({ steps, resultRows = limits.resultRows, offset, budget, signal = new AbortController().signal, ...selection }: Selection & {
      steps: unknown; resultRows?: number; offset?: number; budget?: RowBudget; signal?: AbortSignal;
    }) {
      const loaded = select(selection);
      if (!loaded.ok) return loaded;
      const result = analysis.query({ table: frameOf({ loaded: loaded.value }), limit: resultRows, signal,
        ...(offset === undefined ? {} : { offset }),
        query: { steps, tables, maxRows: limits.maxRows, maxColumns: limits.maxColumns, ...(budget ? { budget } : {}) } });
      return result.ok ? { ok: true as const, value: { table: loaded.value.name, ...result.value } } : result;
    },
    exportFrame({ steps, signal, ...selection }: Selection & { steps: unknown; signal?: AbortSignal }) {
      signal?.throwIfAborted();
      const loaded = select(selection);
      if (!loaded.ok) return loaded;
      const result = recipeFrame({ table: frameOf({ loaded: loaded.value }), steps, tables, maxRows: limits.maxRows, maxColumns: limits.maxColumns });
      return result.ok ? { ok: true as const, value: { frame: result.value, table: loaded.value.name } } : result;
    },
    async querySql({ sql, limit, offset, signal, ...selection }: Selection & { sql: string; limit: number; offset?: number; signal: AbortSignal }) {
      const loaded = select(selection);
      if (!loaded.ok) return loaded;
      // The recipe adapter remains usable without a native SQL dependency.
      if (!required.sqlAnalysis) return fail({ code: "sql_unavailable", message: "Enable an SQL analysis adapter or pass recipe steps." });
      const result = await required.sqlAnalysis.query({ table: frameOf({ loaded: loaded.value }), query: sql, limit, signal, ...(offset === undefined ? {} : { offset }) });
      return result.ok ? { ok: true as const, value: { table: loaded.value.name, ...result.value } } : result;
    },
    tables: () => [...tables.values()].map(loaded => ({ name: loaded.name, rowCount: loaded.rowCount })),
  };
}

// The build supplies a path beside the installed runtime or relative to the public analysis bundle.
declare const IMPORT_WORKER_PATH: string;

async function parseInWorker(input: WorkerInput): Promise<Result<LoadedTable>> {
  // Copy only the attachment's bytes. A Buffer view may span a much larger pooled backing store.
  const bytes = Uint8Array.from(input.bytes);
  const worker = new Worker(IMPORT_WORKER_PATH, { workerData: { ...input, bytes }, transferList: [bytes.buffer] });
  const parsed = await new Promise<Result<WorkerTable>>((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("Spreadsheet import worker exited without a result")));
  });
  if (!parsed.ok) return parsed;
  const { data, columns, rowCount, selection } = parsed.value;
  return { ok: true, value: { name: input.name, table: table(data), data, columns, rowCount, ...(selection ? { selection } : {}) } };
}

async function parseFile(input: AttachmentInput & { limits: Limits }): Promise<Result<LoadedTable>> {
  const { bytes, fileName, limits } = input;
  // Check compressed input before invoking a format parser.
  // Enforce the byte limit for multibyte text as well as ASCII.
  if (bytes.length > limits.maxBytes) return fail({ code: "too_large", message: `The file exceeds the ${limits.maxBytes}-byte limit.` });
  try {
    if (/\.xlsx?$/i.test(fileName)) return await parseInWorker(input);
    // A worksheet selector has meaning only for Excel workbooks.
    if (input.sheet !== undefined) return fail({ code: "bad_sheet", message: "Worksheet selection is available for XLS and XLSX files." });
    if (/\.(csv|tsv)$/i.test(fileName)) return await loadTable(input);
    if (/\.json$/i.test(fileName)) return await parseInWorker(input);
    return fail({ code: "bad_format", message: "Use CSV, TSV, XLS, XLSX or JSON." });
  } catch {
    // Parser exceptions can include XML, ZIP or JSON excerpts from the private attachment.
    return fail({ code: "bad_file", message: "The attachment could not be parsed as its declared format." });
  }
}
