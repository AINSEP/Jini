import { trimCharsEnd } from "@jini-ai/core/primitives";
import { SLUG_PATTERN } from "./write-service.js";
import { deriveAvailableName } from "@jini-ai/core/naming";

/** Form duplication supplies the required immutable slug before calling the audited create.
 * Core owns the bounded suffix search; the host supplies slugification and reserved names. */

/** The ceiling `SLUG_PATTERN` (`^[a-z0-9][a-z0-9-]{0,63}$`) itself imposes: 1 + 63 characters. */
export const FORM_SLUG_MAX_LENGTH = 64;

/** A name with no sluggable characters still needs a valid base for collision search. */
const FALLBACK_SLUG = "form";

/** Cap the host-derived slug and trim exposed hyphens; an empty result remains empty.
 * @returns At most {@link FORM_SLUG_MAX_LENGTH} characters; the duplicate search owns fallback.
 * @complexity O(n) in the name's length. */
export function slugifyFormName(
  { name, slugify }: { name: string; slugify: (name: string) => string },
  _optional: Record<string, never> = {},
): string {
  return trimCharsEnd({ text: slugify(name).slice(0, FORM_SLUG_MAX_LENGTH), chars: "-" });
}

/** Find a valid, unreserved slug using the host's Trash-inclusive `isTaken` lookup.
 * This search is advisory: the DB unique index still rejects concurrent insert collisions.
 * @returns A free slug within the length ceiling, with its numeric suffix preserved.
 * @throws {Error} When `required.maxAttempts` candidates are exhausted.
 * @complexity O(required.maxAttempts) collision checks. */
export async function deriveAvailableFormSlug(
  required: { name: string; slugify: (name: string) => string; maxAttempts: number; reservedSlugs: ReadonlySet<string>; isTaken: (slug: string) => Promise<boolean> },
  _optional: Record<string, never> = {}
): Promise<string> {
  const base = slugifyFormName({ name: required.name, slugify: required.slugify }) || FALLBACK_SLUG;

  return deriveAvailableName(
    {
      base,
      withSuffix: ({ base, suffix }) => withSuffix(base, suffix),
      // Invalid and reserved candidates advance the same bounded search as occupied slugs.
      isTaken: async ({ candidate }) => {
        if (required.reservedSlugs.has(candidate)) return true;
        if (!SLUG_PATTERN.test(candidate)) return true;
        return required.isTaken(candidate);
      },
      exhaustionMessage: ({ maxAttempts }) =>
        `no free slug could be derived from '${required.name}' after ${maxAttempts} attempts — ` +
        "give the copy an explicit slug",
    },
    { maxAttempts: required.maxAttempts },
  );
}

/** Shorten only the base: the numeric suffix must survive to distinguish colliding slugs.
 * @complexity O(1). */
function withSuffix(base: string, suffix: number): string {
  const tail = `-${suffix}`;
  const room = FORM_SLUG_MAX_LENGTH - tail.length;
  return `${trimCharsEnd({ text: base.slice(0, room), chars: "-" })}${tail}`;
}
