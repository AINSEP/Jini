import type { DatabaseSync } from "node:sqlite";
import type { SqliteReadableTable } from "./index.js";

// SQLite identifier matching folds ASCII only. Unicode case folding would conflate distinct names.
export function sqliteName(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function ordinaryTables(db: DatabaseSync): string[] {
  return db.prepare("PRAGMA main.table_list").all()
    .filter(({ schema, type, name }) => schema === "main" && type === "table" && !sqliteName(String(name)).startsWith("sqlite_"))
    .map(({ name }) => String(name));
}

export interface SqliteColumn {
  readonly name: string;
  readonly hidden: number;
}

export function tableColumns(db: DatabaseSync, table: string): SqliteColumn[] {
  return db.prepare("SELECT name, hidden FROM pragma_table_xinfo(?, 'main')").all(table)
    .map(({ name, hidden }) => ({ name: String(name), hidden: Number(hidden) }));
}

export function readableSchema(db: DatabaseSync, allowed: readonly SqliteReadableTable[]): SqliteReadableTable[] {
  const declarations = new Map(allowed.map(({ table, columns }) => [sqliteName(table), new Set(columns.map(sqliteName))]));
  return ordinaryTables(db).flatMap((table) => {
    const names = declarations.get(sqliteName(table));
    if (!names?.size) return [];
    // Virtual generated columns can evaluate dependencies outside the granted projection.
    const columns = tableColumns(db, table)
      .filter(({ hidden, name }) => hidden === 0 && names.has(sqliteName(name)))
      .map(({ name }) => name);
    return columns.length ? [{ table, columns }] : [];
  });
}

/** Allow only built-ins whose evaluation cannot inspect SQLite or connection internals. */
export const readFunctions: ReadonlySet<string> = new Set([
  "abs", "avg", "char", "coalesce", "concat", "concat_ws", "count", "cume_dist",
  "date", "datetime", "dense_rank", "first_value", "glob", "group_concat", "hex",
  "if", "ifnull", "iif", "instr", "julianday", "lag", "last_value", "lead", "length",
  "like", "likelihood", "likely", "lower", "ltrim", "max", "min", "nth_value",
  "ntile", "nullif", "octet_length", "percent_rank", "quote", "rank", "replace",
  "round", "row_number", "rtrim", "sign", "strftime", "string_agg", "substr",
  "substring", "sum", "time", "timediff", "total", "trim", "typeof", "unhex",
  "unicode", "unixepoch", "unlikely", "upper",
]);
