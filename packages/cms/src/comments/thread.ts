import type { CommentRecord, CommentThreadNode } from "./types.js";

/** Preserve adapter ordering and omit unreachable parents. Each reachable node scans the rows,
 * matching the existing O(n²) assembly; storage scoping and ordering remain adapter-owned. */
export function buildCommentThread({ comments, parentId }: {
  comments: readonly CommentRecord[]; parentId: string | null;
}): CommentThreadNode[] {
  return comments.filter((comment) => comment.parentId === parentId)
    .map((comment) => ({ comment, replies: buildCommentThread({ comments, parentId: comment.id }) }));
}
