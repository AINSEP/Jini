import type { DatabaseSync, SQLOutputValue, StatementSync } from "node:sqlite";
import { redactSecrets } from "@jini-ai/core";
import { openConfiguredNodeSqlite, requireSqliteAuthorizer } from "../sqlite/node-sqlite.js";
import type { SqliteReadableTable, SqliteReadQueryResult } from "./index.js";
import { readFunctions, readableSchema, sqliteName } from "./policy.js";
import { handleSqliteProcess } from "./process.js";
import { requireSingleStatement, statementForm } from "./statement.js";

export interface SqliteReadRequest {
  readonly filePath: string;
  readonly readable: readonly SqliteReadableTable[];
  readonly maxRows: number;
  readonly maxBytes: number;
  readonly exactSecrets: readonly string[];
  readonly sql?: string;
}

function readRefusal(granted: Map<string, Set<string>>, table: string | null, column: string | null, schema: string | null): string | undefined {
  // For count(*) and other zero-column reads SQLite may report an empty column
  // and a null schema. This connection has no attached databases or temp tables.
  if (schema !== "main" && !(schema === null && column === "")) return "only the main database is readable";
  const columns = granted.get(sqliteName(table ?? ""));
  if (!columns) return "the table is not an allowed ordinary table";
  if (column === "" || columns.has(sqliteName(column ?? ""))) return;
  return "the column is not on the readable list";
}

function installAuthorizer(db: DatabaseSync, readable: readonly SqliteReadableTable[]): () => string | undefined {
  const { constants: c } = requireSqliteAuthorizer();
  const granted = new Map(readable.map(({ table, columns }) => [sqliteName(table), new Set(columns.map(sqliteName))]));
  // SQLite uses the context field for both stored views and query-local CTEs.
  // Refuse contexts named by a stored view, even when SQLite reports no read of the view itself.
  const views = new Set(db.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'view'").all()
    .map(({ name }) => sqliteName(String(name))));
  let refusal: string | undefined;
  db.setAuthorizer((action, table, column, schema, context) => {
    // The resolver can issue more callbacks after a denied column in a join.
    refusal ??= authorize(action, table, column, schema, context);
    return refusal === undefined ? c.SQLITE_OK : c.SQLITE_DENY;
  });
  return () => refusal;

  function authorize(action: number, table: string | null, column: string | null, schema: string | null, context: string | null): string | undefined {
    if (context !== null && views.has(sqliteName(context))) return "reads through views are disabled";
    switch (action) {
      case c.SQLITE_SELECT:
      case c.SQLITE_RECURSIVE:
        return;
      case c.SQLITE_READ:
        return readRefusal(granted, table, column, schema);
      case c.SQLITE_FUNCTION:
        return readFunctions.has(column ?? "") ? undefined : "the SQL function is not permitted";
      case c.SQLITE_PRAGMA:
        return "pragmas are disabled";
      default:
        return "only reads within a SELECT are permitted";
    }
  }
}

function sqliteReadError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  // SQLite errors can echo unredacted SQL, schema names, literals or file paths.
  if (message.startsWith("no such table:")) return "the referenced table does not exist or is outside the main database";
  if (message.startsWith("no such column:")) return "the referenced column could not be resolved";
  if (message.includes("database is locked")) return "the database is busy";
  return "SQLite could not prepare or evaluate the SELECT";
}

function runSelect(db: DatabaseSync, readable: readonly SqliteReadableTable[], sql: string, request: SqliteReadRequest): SqliteReadQueryResult {
  if (statementForm(sql) !== "SELECT") throw new Error("SQL refused because only a SELECT statement is permitted.");
  const refused = installAuthorizer(db, readable);
  let stmt: StatementSync;
  try {
    stmt = db.prepare(sql);
  } catch (error) {
    throw new Error(`SQL refused because ${refused() ?? sqliteReadError(error)}.`);
  }
  requireSingleStatement(sql, stmt.sourceSQL);
  try {
    return collect(stmt, request);
  } catch (error) {
    throw new Error(`SQL refused because ${refused() ?? sqliteReadError(error)}.`);
  }
}

function display(value: SQLOutputValue, secrets: readonly string[]): string | number | null {
  if (typeof value === "string") return redactSecrets({ input: value }, { exactSecrets: [...secrets] });
  if (typeof value === "bigint") {
    const numeric = Number(value);
    return Number.isSafeInteger(numeric) ? numeric : value.toString();
  }
  // Binary values can carry the same secrets as text with no reliable decoding.
  if (value instanceof Uint8Array) return "[binary value withheld]";
  return value;
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function exceedsRawBudget(values: readonly SQLOutputValue[], remaining: number): boolean {
  for (const value of values) {
    if (typeof value === "string") remaining -= Buffer.byteLength(value);
    if (remaining < 0) return true;
  }
  return false;
}

function collect(stmt: StatementSync, { maxRows, maxBytes, exactSecrets }: SqliteReadRequest): SqliteReadQueryResult {
  const rows: (string | number | null)[][] = [];
  const names = stmt.columns().map(({ name }) => name);
  if (exceedsRawBudget(names, maxBytes)) return { columns: [], rows, truncated: "bytes" };
  const columns = names.map(name => String(display(name, exactSecrets)));
  // Reserve the longest truncation marker so the final JSON always fits.
  let bytes = jsonBytes({ columns, rows, truncated: "bytes" });
  if (bytes > maxBytes) return { columns: [], rows, truncated: "bytes" };

  stmt.setReadBigInts(true);
  stmt.setReturnArrays(true);
  const values = stmt.iterate() as unknown as Iterable<readonly SQLOutputValue[]>;
  for (const row of values) {
    if (rows.length === maxRows) return { columns, rows, truncated: "rows" };
    if (exceedsRawBudget(row, maxBytes - bytes)) return { columns, rows, truncated: "bytes" };
    const result = row.map(value => display(value, exactSecrets));
    bytes += jsonBytes(result) + Number(rows.length > 0);
    if (bytes > maxBytes) return { columns, rows, truncated: "bytes" };
    rows.push(result);
  }
  return { columns, rows, truncated: null };
}

handleSqliteProcess((request: SqliteReadRequest) => {
  requireSqliteAuthorizer();
  let db: DatabaseSync;
  try {
    db = openConfiguredNodeSqlite(request.filePath, { readOnly: true }, ["trusted_schema = OFF", "query_only = ON"]);
  } catch {
    throw new Error("Could not open the configured SQLite file in read-only mode.");
  }
  try {
    // Keep schema classification and statement execution in a single read snapshot.
    db.exec("BEGIN");
    const readable = readableSchema(db, request.readable);
    return request.sql === undefined ? readable : runSelect(db, readable, request.sql, request);
  } finally {
    db.close();
  }
});
