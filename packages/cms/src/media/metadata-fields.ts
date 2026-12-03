import { MediaValidationError } from "./types.js";

/** Shared slug max-length rule (2026-09-07) — same bound as `post.ts`'s `MAX_SLUG_LENGTH`, reused
 *  rather than inventing a second number. `post.ts` only enforces this on its EXPLICIT/caller-
 *  supplied slug path (`resolveExplicitSlug`, reject-with-error); its own title-derived path is
 *  uncapped. Media applies the same bound to BOTH paths, but differently per path's nature: an
 *  explicit edit (`resolveSlugForUpdate`) rejects with an error, exactly like `post.ts`,
 *  because a human typed it and should see why it was refused; a derived slug
 *  (`deriveUniqueMediaSlug`) truncates instead of rejecting, because nothing is prompting a
 *  human for a shorter value — silently truncating an internally-derived value is the same
 *  "coerce, don't fail" convention `deriveTitleFromFilename`/`slugifyMediaTitle` already use. */
export const MEDIA_MAX_SLUG_LENGTH = 120;

/** Shared bound for explicit metadata edits and byte-observed automatic descriptions. */
export const MEDIA_MAX_DESCRIPTION_LENGTH = 2000;

/** Rejects an over-long description before any write. `undefined` (omitted) always passes. */
export function assertDescriptionWithinLimit(description: string | undefined): void {
  if (description !== undefined && description.trim().length > MEDIA_MAX_DESCRIPTION_LENGTH) {
    throw new MediaValidationError({ message: `description must be ${MEDIA_MAX_DESCRIPTION_LENGTH} characters or fewer (MEDIA_MAX_DESCRIPTION_LENGTH); shorten it and try again` });
  }
}

/** A supplied concurrency guard must never degrade into an unconditional write through coercion
 * or a wrong JSON type. Safe integers keep the version comparison exact across JSON transports. */
export function parseOptionalMediaVersion({ raw }: { raw: unknown }, _optional = {}): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
    throw new MediaValidationError({ message: "media.expectedVersion must be a positive safe integer returned by the media read tool; inspect the current image and metadata before retrying" });
  }
  return raw;
}

/**
 * @file Optional media metadata field parsing for an untyped request body: undefined means omitted, null means clear (string fields) or is rejected (title/slug).
 */

/** Describes a rejected field's actual runtime shape for an error message — bare `typeof` collapses
 *  an array into `"object"`, which reads as misleading in a "must be a string" message.
 *  @complexity O(1). */
function describeType({ raw }: { raw: unknown }, _optional = {}): string {
  return Array.isArray(raw) ? "array" : typeof raw;
}

/**
 * `undefined` means "field omitted, leave it alone" and stays `undefined`. `null` means "explicit
 * clear": `alt`/`caption`/`credit`/`description` have no "keep existing" fallback in `updateMediaMetadata`
 * (unlike `title` — see {@link parseOptionalTitleField}) — an empty string IS their cleared
 * representation there (`input.alt.trim()`, no `|| existing.alt`), and `uploadMedia` already
 * collapses omitted and empty to the same stored value (`input.alt?.trim() ?? ""`). So `null` maps
 * to `""` here rather than being passed through: both service functions' own input types are
 * `string | undefined` with no `null` case, and forwarding a literal `null` would call `.trim()` on
 * `null` and throw a `TypeError`, not clear the field. (`description` differs only at upload: omitted
 * stores no key rather than `""`; an explicit clear through here still stores `""`.) Anything that is neither `undefined`, `null`,
 * nor a `string` is rejected outright — silently `String()`-coercing an object or array would store
 * its stringified form (e.g. `"[object Object]"`) as visible, screen-reader-announced field text
 * instead of failing loudly.
 *
 * @complexity O(1).
 */
export function parseOptionalStringField({ raw, field }: { raw: unknown; field: string }, _optional = {}): string | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return "";
  if (typeof raw !== "string") {
    throw new MediaValidationError({ message: `media.${field} must be a string or null, got ${describeType({ raw })}` });
  }
  return raw;
}

/**
 * Same omitted/provided contract as {@link parseOptionalStringField}, but for `title`: unlike
 * `alt`/`caption`/`credit`, `updateMediaMetadata` gives `title` a "keep existing" fallback
 * (`input.title.trim() || existing.title`) because title is required and always displayed — there
 * is no empty-string representation of "no title" for it to fall through to. A `null` here can
 * therefore neither be silently mapped to `""` (that would round-trip back to the existing title
 * instead of clearing it) nor silently ignored (that would hide a client's explicit clear request)
 * — it is rejected with a message naming the reason. A non-string, non-null value is rejected the
 * same way as {@link parseOptionalStringField}.
 *
 * @complexity O(1).
 */
export function parseOptionalTitleField({ raw }: { raw: unknown }, _optional = {}): string | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) {
    throw new MediaValidationError({ message: "media.title cannot be cleared to null; title is required and cannot be empty" });
  }
  if (typeof raw !== "string") {
    throw new MediaValidationError({ message: `media.title must be a string, got ${describeType({ raw })}` });
  }
  return raw;
}

/**
 * Same omitted/provided/reject-null shape as {@link parseOptionalTitleField}, for the same reason:
 * `slug` (2026-09-07) has no empty-string "cleared" representation either — `updateMediaMetadata`'s
 * own `resolveSlugForUpdate` (`@jini-ai/cms/media`) rejects an empty or malformed slug outright
 * rather than treating it as "unset". Format/uniqueness validation itself stays entirely in that
 * service function (`MediaValidationError`/`MediaConflictError`) — this parser's only job is the
 * same undefined-vs-provided/wrong-JSON-type boundary every other field parser in this file owns.
 *
 * @complexity O(1).
 */
export function parseOptionalSlugField({ raw }: { raw: unknown }, _optional = {}): string | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) {
    throw new MediaValidationError({ message: "media.slug cannot be cleared to null; slug is required and cannot be empty" });
  }
  if (typeof raw !== "string") {
    throw new MediaValidationError({ message: `media.slug must be a string, got ${describeType({ raw })}` });
  }
  return raw;
}
