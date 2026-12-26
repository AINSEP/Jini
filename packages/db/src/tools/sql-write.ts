import { defineTool, ToolInputError, type ToolDescriptor, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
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

function changeRegistration(
  tool: Pick<ToolDescriptor, "id" | "purpose" | "description">,
  key: string,
  handler: ToolHandler,
): ToolRegistration {
  return {
    descriptor: {
      ...tool,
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
    changeRegistration(defineTool({
      id: "sqlite_write",
      purpose: "Change SQLite rows with one statement, after a person approves it.",
      description: `Preview one SQLite INSERT, UPDATE or DELETE and request human approval to apply it.
Use when: The user asked for a change to rows in the tables the host lets you write.
Don't use when: You only need to read data, or you want to undo an earlier write (use sqlite_restore_snapshot).
Arguments: sql, one INSERT, UPDATE or DELETE statement.
Returns: snapshotId and effect (tables, directRows, indirectRows). If nobody approves in time, returns cancelled with a note and nothing changes.
Side effects: After approval, saves a recovery snapshot and then changes the database.
Fails when: The statement is not a single INSERT, UPDATE or DELETE, uses REPLACE conflict handling, writes outside the permitted tables or columns, changes too many rows, breaks a constraint, the database is busy or changed since the preview, or the snapshot cannot be saved.`,
    }), "sql", (ctx, options) => commands.write(inputString(ctx.input, "sql"), { ...options, signal: ctx.signal })),
    changeRegistration(defineTool({
      id: "sqlite_restore_snapshot",
      purpose: "Put the SQLite database back to a saved snapshot, after a person approves it.",
      description: `Request human approval to restore a SQLite snapshot and save the current database first.
Use when: The user asked to undo a change and you have the snapshot ID from a sqlite_write receipt.
Don't use when: The user did not ask for a restore, or only some rows need correcting (use sqlite_write).
Arguments: snapshotId, the ID of the snapshot to restore.
Returns: restored (the snapshot used) and snapshotId (the new snapshot of the database as it was before the restore). A retentionWarning is added if older snapshots could not be pruned. If nobody approves in time, returns cancelled with a note and nothing changes.
Side effects: Replaces the database with the snapshot. Changes made after that snapshot are lost from the live database.
Fails when: The snapshot ID is invalid or unknown, the host cannot close its database connections for a restore, or the database or snapshot changed since the preview.`,
    }), "snapshotId", (ctx, options) => commands.restore(inputString(ctx.input, "snapshotId"), { ...options, signal: ctx.signal })),
  ];
}
