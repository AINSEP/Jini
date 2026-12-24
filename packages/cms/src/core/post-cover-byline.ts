import { PostValidationError } from "../posts/post.js";

/**
 * @file The cover and byline rules of a post write. Shared source: the save path re-exports them from
 * `posts/post-write-fields.ts`, and the template preview route checks unsaved values with them.
 */

/** Upper bound on a featured-image media id (UUIDs are 36 chars; slugs are resolved to ids first). */
export const MAX_FEATURED_MEDIA_ID_LENGTH = 200;

/** Featured image (2026-10-05) — same tri-state as {@link normalizePublishAt}. Shape only: whether
 *  the asset exists is checked by the caller that resolved it (the agent tool / media picker).
 *  @throws {PostValidationError} When the value is not a short non-empty string. @complexity O(1). */
export function normalizeFeaturedMediaId({ value }: { value: unknown }, _optional: Record<string, never> = {}): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.trim() === "" || value.length > MAX_FEATURED_MEDIA_ID_LENGTH) {
    throw new PostValidationError(`featuredMediaId must be a media asset id (1-${MAX_FEATURED_MEDIA_ID_LENGTH} characters) or null`);
  }
  return value.trim();
}

/** Validates trimmed display credit without coercing untrusted objects into names.
 * @throws PostValidationError for a non-string credit or more than 200 display characters.
 * @complexity O(n) time/space in the supplied credit's length for trimming.
 */
export function normalizePostAuthor(required: { author: unknown }, _optional: Record<string, never> = {}): string | null {
  const { author } = required;
  if (author === undefined || author === null) return null;
  if (typeof author !== "string") throw new PostValidationError("author must be a string or null");
  const displayName = author.trim();
  if ([...displayName].length > 200) throw new PostValidationError("author must be at most 200 characters");
  return displayName || null;
}

/** Only a real boolean may enable the public byline. */
export function normalizeShowPostAuthor(required: { showAuthor: unknown }, _optional: Record<string, never> = {}): boolean | undefined {
  const { showAuthor } = required;
  if (showAuthor === undefined) return undefined;
  if (typeof showAuthor !== "boolean") throw new PostValidationError("showAuthor must be a boolean");
  return showAuthor;
}
