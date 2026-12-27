import { ToolInputError, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import type { SqliteWriteCommands } from "../sql-write/index.js";

export const SQLITE_WRITE_CHAT_INSTRUCTIONS =
  "Use sqlite_write to preview one INSERT, UPDATE or DELETE for human approval. " +
  "If the database or effect changed, ask for a fresh approval before retrying. " +
  "Use sqlite_restore_snapshot only at the user's request. Restoring a snapshot requires separate approval.";

function inputString(input: unknown, key: string): string {
  const value = (input as Record<string, unknown> | undefined)?.[key];
  if (typeof value !== "string") throw new ToolInputError({ message: `Provide a string in the ${key} field.` });
  return value;
}

function changeRegistration(id: string, description: string, key: string, handler: ToolHandler): ToolRegistration {
  return {
    descriptor: {
      id,
      description,
      inputSchema: { type: "object", properties: { [key]: { type: "string" } }, required: [key], additionalProperties: false },
      readOnly: false,
      metadata: { approval: { class: "edit", confirmation: "direct" } },
    },
    async handler(ctx, options) {
      try {
        return await handler(ctx, options);
      } catch (error) {
        throw new ToolInputError({ message: error instanceof Error ? error.message : "The SQLite change failed." });
      }
    },
    policy: { authorize: () => "allow" },
  };
}

/** Mount only on owner runs that are entitled to propose the configured changes. */
export function createSqliteWriteTools(commands: SqliteWriteCommands): ToolRegistration[] {
  return [
    changeRegistration("sqlite_write", "Preview one SQLite INSERT, UPDATE or DELETE and request human approval to apply it.", "sql",
      (ctx, options) => commands.write(inputString(ctx.input, "sql"), { ...options, signal: ctx.signal })),
    changeRegistration("sqlite_restore_snapshot", "Request human approval to restore a SQLite snapshot and save the current database first.", "snapshotId",
      (ctx, options) => commands.restore(inputString(ctx.input, "snapshotId"), { ...options, signal: ctx.signal })),
  ];
}
