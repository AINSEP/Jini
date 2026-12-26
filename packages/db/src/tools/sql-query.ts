import { ToolInputError, type AgentToolDefinition, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import type { SqliteReadQuery } from "../sql-query/index.js";
import { registrations } from "./registration.js";

const catalog = [
  {
    name: "sqlite_list_readable",
    purpose: "Show which SQLite tables and columns may be read.",
    description: `List the SQLite tables and columns available for read-only queries.
Use when: You need the table and column names before writing a query with sqlite_read_query.
Don't use when: You already have the list and want rows. Use sqlite_read_query instead.
Arguments: Takes no arguments.
Returns: One entry per readable table, with its readable column names.
Side effects: None.
Fails when: The database file cannot be opened read-only, the read times out, or the run is cancelled.`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    sideEffects: "none",
    authorization: { permission: "sqlite.query.read" },
  },
  {
    name: "sqlite_read_query",
    purpose: "Read rows with one SQLite SELECT, with secrets masked and results capped.",
    description: `Run one SQLite SELECT over listed tables and columns, with redaction and result limits.
Use when: You need rows or counts from the tables that sqlite_list_readable returns.
Don't use when: You want to change data, or you do not yet know the table and column names (use sqlite_list_readable first).
Arguments: sql, one SELECT statement.
Returns: columns, rows and truncated. truncated is "rows" or "bytes" when a limit cut the result short, otherwise null. Secrets in text are masked and binary values are withheld.
Side effects: None.
Fails when: The statement is not a single SELECT, it reads a table or column that is not listed, reads through a view, uses a pragma or a function that is not permitted, the database is busy, or the query times out.`,
    inputSchema: {
      type: "object",
      properties: { sql: { type: "string", description: "One SQLite SELECT statement." } },
      required: ["sql"],
      additionalProperties: false,
    },
    sideEffects: "none",
    authorization: { permission: "sqlite.query.read" },
  },
] as const satisfies readonly AgentToolDefinition[];

export const SQLITE_READ_QUERY_CHAT_INSTRUCTIONS =
  "Use sqlite_list_readable to find available tables and columns before running sqlite_read_query. " +
  "Select explicit columns and narrow the result with WHERE, ORDER BY and LIMIT as needed. " +
  "Tell the user if results were truncated.";

function sqlInput(input: unknown): string {
  const sql = (input as { sql?: unknown } | undefined)?.sql;
  if (typeof sql !== "string") throw new ToolInputError({ message: "Provide a SQL string in the sql field." });
  return sql;
}

async function readCall<T>(perform: () => Promise<T>): Promise<T> {
  try {
    return await perform();
  } catch (error) {
    throw new ToolInputError({ message: error instanceof Error ? error.message : "The SQLite read failed." });
  }
}

/** Mount only on runs that are entitled to the host's entire configured read projection. */
export function createSqliteReadQueryTools(reader: SqliteReadQuery): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    sqlite_list_readable: (ctx) => readCall(() => reader.list(ctx.signal)),
    sqlite_read_query: (ctx) => readCall(() => reader.query(sqlInput(ctx.input), ctx.signal)),
  };
  return registrations({ catalog, handlers, risks: new Map(catalog.map(({ name, sideEffects }) => [name, sideEffects])) });
}
