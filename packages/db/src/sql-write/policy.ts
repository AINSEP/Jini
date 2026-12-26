import type { DatabaseSync } from "node:sqlite";
import { requireSqliteAuthorizer } from "../sqlite/node-sqlite.js";
import type { SqliteReadableTable } from "../sql-query/index.js";
import { ordinaryTables, readFunctions, readableSchema, sqliteName, tableColumns } from "../sql-query/policy.js";
import { sqlTokens } from "../sql-query/statement.js";

export interface WritableTable {
  readonly table: string;
  readonly columns: ReadonlySet<string>;
  readonly allColumns: readonly string[];
  readonly full: boolean;
  readonly autoIncrement: boolean;
}

interface SchemaEntry {
  readonly type: string;
  readonly name: string;
  readonly sql: string | null;
}

const protectedWords: ReadonlySet<string> = new Set([
  "auth", "authentication", "authorization", "credential", "credentials", "secret", "secrets",
  "password", "passwords", "token", "tokens", "permission", "permissions", "privilege", "privileges",
  "approval", "approvals", "audit", "migration", "migrations", "role", "roles", "grant", "grants",
  "principal", "principals", "acl", "rbac",
]);

const protectedTables: ReadonlySet<string> = new Set([
  "change_sets", "change_set_items", "database_ledger", "gated_mutation_tokens",
  "outbox_events", "restore_points", "setting_definitions", "setting_revisions",
  "setting_values_global", "setting_values_workspace", "setting_values_user",
]);

export function isProtectedName(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return protectedTables.has(words) || words.startsWith("sqlite_") || words.startsWith("sql_query_")
    || /(?:^|_)agent_(?:settings?|values?)(?:_|$)/.test(words)
    || words.split("_").some(word => protectedWords.has(word));
}

function inspectSql(sql: string, word: string): boolean {
  return [...sqlTokens(sql)].some(token => token.toUpperCase() === word);
}

export function rejectsReplace(sql: string): boolean {
  let previous: string | undefined;
  for (const token of sqlTokens(sql)) {
    const current = token.toUpperCase();
    if (current === "REPLACE" && (previous === "OR" || previous === "CONFLICT")) return true;
    previous = current;
  }
  return false;
}

function containsReplaceStatement(sql: string): boolean {
  let previous: string | undefined;
  for (const token of sqlTokens(sql)) {
    const current = token.toUpperCase();
    if (current === "INTO" && previous === "REPLACE") return true;
    previous = current;
  }
  return false;
}

function writableTables(db: DatabaseSync, allowed: readonly SqliteReadableTable[], protectedNames: ReadonlySet<string>, entries: readonly SchemaEntry[]): WritableTable[] {
  const declarations = new Map(allowed.map(({ table, columns }) => [sqliteName(table), new Set(columns.map(sqliteName))]));
  const definitions = new Map(entries.filter(({ type }) => type === "table").map(({ name, sql }) => [sqliteName(name), sql ?? ""]));
  return ordinaryTables(db).flatMap((table) => {
    const key = sqliteName(table);
    const declared = declarations.get(key);
    if (!declared?.size || protectedNames.has(key) || isProtectedName(table)) return [];
    const definition = definitions.get(key) ?? "";
    if (rejectsReplace(definition)) return [];
    const physical = tableColumns(db, table);
    // Generated columns can change even when the SQL touches only a granted column.
    if (physical.some(({ hidden }) => hidden !== 0)) return [];
    const allColumns = physical.map(({ name }) => name);
    const columns = new Set(allColumns.map(sqliteName).filter(name => declared.has(name)));
    if (columns.size === 0) return [];
    return [{ table, columns, allColumns, full: columns.size === allColumns.length, autoIncrement: inspectSql(definition, "AUTOINCREMENT") }];
  });
}

export function writePolicy(db: DatabaseSync, options: {
  writable: readonly SqliteReadableTable[];
  readable: readonly SqliteReadableTable[];
  protectedTables: readonly string[];
}) {
  const { constants: c } = requireSqliteAuthorizer();
  const entries = db.prepare("SELECT type, name, sql FROM main.sqlite_schema").all() as unknown as SchemaEntry[];
  const protectedNames = new Set(options.protectedTables.map(sqliteName));
  const tables = writableTables(db, options.writable, protectedNames, entries);
  const byName = new Map(tables.map(table => [sqliteName(table.table), table]));
  const reads = new Map(readableSchema(db, options.readable)
    .map(({ table, columns }) => [sqliteName(table), new Set(columns.map(sqliteName))]));
  const viewNames = new Set(entries.filter(({ type }) => type === "view").map(({ name }) => sqliteName(name)));
  const unsupportedTriggers = new Set(entries.filter(({ type, sql }) =>
    type === "trigger" && sql !== null && (rejectsReplace(sql) || containsReplaceStatement(sql)))
    .map(({ name }) => sqliteName(name)));

  function grantsWrite(action: number, table: WritableTable | undefined, column: string): string | undefined {
    if (!table) return "the target table is not an allowed ordinary writable table";
    if (action === c.SQLITE_UPDATE) {
      return table.columns.has(column) ? undefined : "the target column is not on the writable list";
    }
    if (!table.full) return "INSERT and DELETE require a grant for every column in the target table";
    if (action === c.SQLITE_INSERT && table.autoIncrement) return "INSERT would change the protected SQLite sequence table";
  }

  function grantsRead(schema: string | null, table: string, column: string): boolean {
    if (schema !== "main" && !(schema === null && column === "")) return false;
    const granted = reads.get(table);
    return granted !== undefined && (column === "" || granted.has(column));
  }

  const mutations = new Set([c.SQLITE_INSERT, c.SQLITE_UPDATE, c.SQLITE_DELETE]);

  function install(capture: { fn: string; triggers: Map<string, string> }) {
    let refusal: string | undefined;
    let mutation = false;
    db.setAuthorizer((action, arg1, arg2, schema, context) => {
      const table = sqliteName(arg1 ?? "");
      const column = sqliteName(arg2 ?? "");
      const origin = context === null ? "" : sqliteName(context);
      refusal ??= authorize(action, table, column, schema, origin);
      return refusal === undefined ? c.SQLITE_OK : c.SQLITE_DENY;
    });
    return { refusal: () => refusal, hasMutation: () => mutation };

    function authorize(action: number, table: string, column: string, schema: string | null, origin: string): string | undefined {
      if (viewNames.has(origin)) return "access through stored views is disabled";
      if (unsupportedTriggers.has(origin)) return "a triggered operation uses the unsupported REPLACE conflict strategy";
      if (mutations.has(action)) {
        mutation = true;
        return schema === "main" ? grantsWrite(action, byName.get(table), column) : "writes outside the main database are disabled";
      }
      return authorizeRead(action, table, column, schema, origin);
    }

    function authorizeRead(action: number, table: string, column: string, schema: string | null, origin: string): string | undefined {
      switch (action) {
        case c.SQLITE_SELECT:
        case c.SQLITE_RECURSIVE:
          return;
        case c.SQLITE_READ:
          if (capture.triggers.get(origin) === table) return;
          return grantsRead(schema, table, column) ? undefined : "a referenced table or column is outside the SQLite grants";
        case c.SQLITE_FUNCTION:
          if (column === capture.fn && capture.triggers.has(origin)) return;
          return readFunctions.has(column) ? undefined : "the SQL function is not permitted";
        default:
          return "the statement uses a SQLite operation outside INSERT, UPDATE and DELETE";
      }
    }
  }

  return { tables, install };
}
