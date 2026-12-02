import type { CommentRecord, ModerationLogEntry } from "./types.js";

/** Projects the audit fields after the adapter has chosen an id and checked the current row. */
export function createModerationLogEntry({ id, input, action, fromStatus, toStatus }: {
  id: string;
  input: Pick<CommentRecord, "id" | "workspaceId"> & Pick<ModerationLogEntry, "actorPrincipalId" | "note" | "at">;
  action: ModerationLogEntry["action"];
  fromStatus: ModerationLogEntry["fromStatus"];
  toStatus: ModerationLogEntry["toStatus"];
}, _optional: Record<string, never> = {}): ModerationLogEntry {
  return {
    id, workspaceId: input.workspaceId, commentId: input.id, actorPrincipalId: input.actorPrincipalId,
    action, fromStatus, toStatus, at: input.at, note: input.note,
  };
}
