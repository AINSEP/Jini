import { SqlCommentRepo } from "../../sql/repo.js";
import type { ModerationLogTableRow, ModerationLogTables } from "../../sql/repo.rows.js";
import type { CommentRepoPort } from "../../ports.js";
import type { CommentStatus, ModerationAction, ModerationLogEntry } from "../../types.js";

/** Test inspection only: assertions read the persisted audit rows through the fixture kernel. */
export type InspectedCommentRepo = CommentRepoPort & {
  listModerationLog(required: { workspaceId: string; commentId: string }): Promise<ModerationLogEntry[]>;
};

export class InspectedSqlCommentRepo extends SqlCommentRepo {
  async listModerationLog(required: { workspaceId: string; commentId: string }, _optional: Record<string, never> = {}): Promise<ModerationLogEntry[]> {
    const rows = await this.kernel.run((db) =>
      db
        .withTables<ModerationLogTables>()
        .selectFrom(this.tables.moderationLog)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("comment_id", "=", required.commentId)
        .orderBy("at", "asc")
        .orderBy("id", "asc")
        .execute()
    );
    return rows.map((row) => toLogEntry({ row }));
  }
}

function toLogEntry({ row }: { row: ModerationLogTableRow }): ModerationLogEntry {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    commentId: row.comment_id,
    actorPrincipalId: row.actor_principal_id,
    action: row.action as ModerationAction,
    fromStatus: row.from_status as CommentStatus | null,
    toStatus: row.to_status as CommentStatus,
    at: row.at,
    note: row.note,
  };
}
