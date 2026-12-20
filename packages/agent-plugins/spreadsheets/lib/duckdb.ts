import { setImmediate } from "node:timers/promises";
import type { DuckDBConnection, DuckDBDataChunk, DuckDBResult, DuckDBValue } from "@duckdb/node-api";
import type { SheetAnalysis, SheetResult, SheetRow, SheetTable, SheetValue } from "./ports.js";
import { defaultLimits, fail, type Result } from "./types.js";

const allowedStatement = /^\s*(?:SELECT|WITH|FROM|PIVOT|SUMMARIZE|VALUES)\b/iu;
const timeout = 5_000;
const options = {
  autoload_known_extensions: "false",
  autoinstall_known_extensions: "false",
  allow_unsigned_extensions: "false",
  allow_persistent_secrets: "false",
  // Configure the spill directory before DuckDB disables external access.
  temp_directory: "",
  max_temp_directory_size: "0B",
  memory_limit: "128MB",
  max_execution_time: "4000",
  threads: "1",
  enable_external_access: "false",
  lock_configuration: "true",
};

export type DuckDbTable = Omit<SheetTable, "columns" | "data"> & {
  columns: (SheetTable["columns"][number] & { sqlType?: "BOOLEAN" })[];
  data: Record<string, SheetValue[]>;
};

type QueryInput = Omit<Parameters<SheetAnalysis<string>["query"]>[0], "table"> & { table: DuckDbTable; office?: true };
type DuckDB = typeof import("@duckdb/node-api").default;

function quote(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"';
}

async function addSheet(connection: DuckDBConnection, table: DuckDbTable, signal: AbortSignal): Promise<void> {
  const fields = table.columns.map(column => quote(column.name) + " " + (column.sqlType ?? (column.type === "number" ? "DOUBLE" : "VARCHAR")));
  (await connection.run("CREATE TABLE sheet (" + fields.join(", ") + ")")).closeSync();
  signal.throwIfAborted();
  const appender = await connection.createAppender("sheet");
  try {
    for (let row = 0; row < table.rowCount; row++) {
      // Yield periodically so cancellation and the deadline can interrupt a large import.
      if (row % 256 === 0) await setImmediate(undefined, { signal });
      for (const { id } of table.columns) appender.appendValue(table.data[id]![row] ?? null);
      appender.endRow();
    }
  } finally {
    appender.closeSync();
  }
}

function sheetValue(value: DuckDBValue): SheetValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  // JSON cannot represent nonfinite doubles or exact integers above its safe range.
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint" && Number.isSafeInteger(Number(value))) return Number(value);
  return String(value);
}

function appendChunk(
  chunk: DuckDBDataChunk,
  columns: string[],
  state: { rows: SheetRow[]; remaining: number; limit: number; skip: number; measure: (row: SheetRow) => number },
): boolean {
  for (let index = 0; index < chunk.rowCount; index++) {
    // Skip the requested prefix without converting it to JavaScript row objects.
    if (state.skip > 0) {
      state.skip--;
      continue;
    }
    // Read only one row beyond the limit to detect truncation without counting the full result.
    if (state.rows.length === state.limit) return false;
    const cells = chunk.getRowValues(index);
    const row = Object.fromEntries(columns.map((column, at) => [column, sheetValue(cells[at] ?? null)]));
    state.remaining -= state.measure(row) + 1;
    if (state.remaining < 0) return false;
    state.rows.push(row);
  }
  return true;
}

function resultBudget(limit: number, office?: true) {
  // Office owns its result policy. Plugin queries still measure bytes for their transport budgets.
  if (office) return { preview: false, maxBytes: Infinity, measure: () => 0 };
  const preview = limit <= 100;
  const maxBytes = preview ? 48 * 1024 : defaultLimits.maxBytes;
  const measure = (value: SheetRow | string[]) => Buffer.byteLength(preview ? JSON.stringify(JSON.stringify(value)) : JSON.stringify(value));
  return { preview, maxBytes, measure };
}

async function readResult(stream: DuckDBResult, { limit, offset = 0, signal, office }: QueryInput): Promise<Result<SheetResult>> {
  const columns = stream.deduplicatedColumnNames();
  const { preview, maxBytes, measure } = resultBudget(limit, office);
  const remaining = maxBytes - measure(columns);
  if (remaining < 0) return fail({ code: "output_too_large", message: "Shorten output column names." });
  const state = { rows: [] as SheetRow[], remaining, limit, skip: offset, measure };
  for await (const chunk of stream) {
    signal.throwIfAborted();
    if (appendChunk(chunk, columns, state)) continue;
    // A preview must return a usable continuation or explain why its first row cannot fit.
    if (preview && state.rows.length === 0) return fail({ code: "output_too_large", message: "A SQL result row exceeds the query response limit. Select fewer columns or use spreadsheet_export." });
    return { ok: true, value: { columns, truncated: true, nextOffset: offset + state.rows.length, rows: state.rows } };
  }
  return { ok: true, value: { columns, rows: state.rows, truncated: false } };
}

function invalidSql() {
  return fail({ code: "bad_sql", message: "Enter one read-only SQL statement over sheet without parameters." });
}

async function select(connection: DuckDBConnection, api: DuckDB, input: QueryInput): Promise<Result<SheetResult>> {
  const extracted = await connection.extractStatements(input.query);
  // Inspect the parsed statement as well as the leading keyword to reject writes or stacked SQL.
  if (extracted.count !== 1) return invalidSql();
  input.signal.throwIfAborted();
  const statement = await extracted.prepare(0);
  try {
    if (statement.statementType !== api.StatementType.SELECT || statement.parameterCount !== 0) return invalidSql();
    input.signal.throwIfAborted();
    const stream = await statement.stream();
    try {
      return await readResult(stream, input);
    } finally {
      stream.closeSync();
    }
  } finally {
    statement.destroySync();
  }
}

async function run(api: DuckDB, input: QueryInput): Promise<Result<SheetResult>> {
  input.signal.throwIfAborted();
  const database = await api.DuckDBInstance.create(":memory:", options);
  try {
    const connection = await database.connect();
    const interrupt = () => connection.interrupt();
    input.signal.addEventListener("abort", interrupt, { once: true });
    try {
      input.signal.throwIfAborted();
      await addSheet(connection, input.table, input.signal);
      return await select(connection, api, input);
    } finally {
      input.signal.removeEventListener("abort", interrupt);
      connection.closeSync();
    }
  } finally {
    database.closeSync();
  }
}

async function loadDuckDB(): Promise<DuckDB | undefined> {
  try {
    return (await import("@duckdb/node-api")).default;
  } catch {
    // The connector may run without the peer or on a platform without its native binary.
    return undefined;
  }
}

function validInput(input: QueryInput): boolean {
  // Office validates host-configured row and SQL limits before calling this adapter.
  const withinLimits = input.office || (input.query.length <= 8_000 && input.limit <= defaultLimits.maxRows);
  return withinLimits && allowedStatement.test(input.query)
    && Number.isInteger(input.limit) && input.limit > 0
    && Number.isSafeInteger(input.offset ?? 0) && (input.offset ?? 0) >= 0;
}

/** Optional adapter. Loading the module does not load the native peer. */
export function createDuckDbAnalysis(): { query(input: QueryInput): Promise<Result<SheetResult>> } {
  let busy = false;
  return {
    async query(input) {
      if (!validInput(input)) return invalidSql();
      if (busy) return fail({ code: "sql_busy", message: "Another SQL query is still running. Retry when it finishes." });
      busy = true;
      const deadline = AbortSignal.timeout(timeout);
      const signal = AbortSignal.any([deadline, input.signal]);
      try {
        const api = await loadDuckDB();
        if (!api) return fail({ code: "sql_unavailable", message: "Install the optional DuckDB peer in the connector runtime or pass recipe steps." });
        return await run(api, { ...input, signal });
      } catch {
        // Do not expose SQL diagnostics, which can contain private worksheet text and native paths.
        if (input.signal.aborted) return fail({ code: "cancelled", message: "The spreadsheet query was cancelled." });
        if (deadline.aborted) return fail({ code: "sql_timeout", message: "The SQL query exceeded its five-second analysis limit." });
        return fail({ code: "bad_sql", message: "DuckDB could not run the query. Check its syntax and the quoted worksheet column names." });
      } finally {
        busy = false;
      }
    },
  };
}
