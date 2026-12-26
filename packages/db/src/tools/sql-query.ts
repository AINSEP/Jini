import { ToolInputError, type AgentToolDefinition, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import type { SqliteReadQuery } from "../sql-query/index.js";
import { registrations } from "./registration.js";

const catalog = [
  {
    name: "sqlite_list_readable",
    description: "List the SQLite tables and columns available for read-only queries.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    sideEffects: "none",
    authorization: { permission: "sqlite.query.read" },
  },
  {
    name: "sqlite_read_query",
    description: "Run one SQLite SELECT over listed tables and columns, with redaction and result limits.",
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
