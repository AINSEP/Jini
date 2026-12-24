import { ToolInputError } from "./tool-input-errors.js";

/**
 * @file The opaque `${createdAt}::${id}` keyset cursor shared by the `(created_at, id)`-ordered
 * list queries (the database ledger, the comment moderation queue).
 *
 * The cursor carries the position itself rather than naming a row to look up, so a page resumes
 * correctly even after the row it ended on was deleted: the comment queue's cursor used to be the
 * last comment's id, and once another moderator purged that comment, every "Load more" was refused
 * with "invalid cursor" and retrying sent the same cursor forever.
 */

/** A position in a `(created_at, id)` order. */
export type KeysetPosition = { createdAt: string; id: string };

/** Builds the cursor for the row a page ended on. @complexity O(1). */
export function encodeKeysetCursor(required: KeysetPosition, optional: { list?: string } = {}): string {
  const position = `${required.createdAt}::${required.id}`;
  return optional.list === undefined ? position : `list=${encodeURIComponent(optional.list)}|${position}`;
}

/** Splits a cursor {@link encodeKeysetCursor} built. A cursor it could not have built used to decode
 *  to `null` and read as "no cursor", silently restarting the scan from its first page (the newest
 *  ledger row; the oldest queued comment).
 *  @throws {ToolInputError} `invalid cursor` (a 400 to the tool and admin transports alike).
 *  @complexity O(cursor length). */
export function decodeKeysetCursor(required: { cursor: string }, optional: { list?: string } = {}): KeysetPosition {
  const position = positionForList(required.cursor, optional.list);
  const separatorIndex = position.indexOf("::");
  const createdAt = position.slice(0, separatorIndex);
  const id = position.slice(separatorIndex + 2);
  if (separatorIndex < 0 || id.length === 0 || Number.isNaN(Date.parse(createdAt))) {
    throw new ToolInputError({ message: "invalid cursor" });
  }
  return { createdAt, id };
}

/** A legacy cursor starts with a timestamp and can still resume a page after an upgrade. */
function positionForList(cursor: string, list: string | undefined): string {
  if (!cursor.startsWith("list=")) return cursor;
  const prefix = list === undefined ? undefined : `list=${encodeURIComponent(list)}|`;
  if (prefix === undefined || !cursor.startsWith(prefix)) throw new ToolInputError({ message: "invalid cursor" });
  return cursor.slice(prefix.length);
}
