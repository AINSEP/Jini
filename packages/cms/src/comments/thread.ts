import type { CommentRecord, CommentThreadNode } from "./types.js";

/** Build replies from already chronological, workspace/entry/status-scoped rows. */
export function buildCommentThread({ comments, parentId }: {
  comments: readonly CommentRecord[]; parentId: string | null;
}, _optional: Record<string, never> = {}): CommentThreadNode[] {
  return comments.filter(comment => comment.parentId === parentId)
    .map(comment => ({ comment, replies: buildCommentThread({ comments, parentId: comment.id }) }));
}
