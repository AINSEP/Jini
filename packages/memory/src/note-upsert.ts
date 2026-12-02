/** @module note-upsert
 * Pure validation for a host-defined note taxonomy, shared by NoteStore and consumers.
 * The host-injected input-validity decision behind `NoteStore.upsertEntry`, testable
 * without the filesystem-backed store.
 * Split out of `note-store.ts` to keep that file under the size limit.
 */
/**
 * True when an `upsertEntry` input has a non-empty `name` and a `type` the
 * host taxonomy recognizes. `isType` is the store's own `isValidType` check,
 * passed in explicitly (per the two-object dependency convention) since
 * "valid type" is bound to a specific store's `validTypes` set.
 */
export function isValidUpsertInput(
  { name, type, isType }: { name: string; type: string; isType: (required: { type: unknown }) => boolean }, _optional: Record<string, never> = {},
): boolean {
  return Boolean(name) && isType({ type });
}
