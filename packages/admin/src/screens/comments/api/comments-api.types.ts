import type { AdminComment as QueueComment } from "../../../core/ports/comments.js";
export type { CommentStatus } from "@jini-ai/core/contracts/site/comments-providers";

/** The legacy client keeps mutable rows and requires the workspace metadata from the wire. */
type MutableQueueComment = { -readonly [Key in keyof QueueComment]: QueueComment[Key] };

export interface AdminComment extends MutableQueueComment {
  workspaceId: string;
}

/** A keyset-paginated moderation-queue page — mirrors `ModerationQueuePage`. */
export interface AdminCommentsQueuePage {
  items: AdminComment[];
  nextCursor: string | null;
}
