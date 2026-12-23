/** Shared source copy; React callers translate it and headless callers return it directly. */
export const USER_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  GRANT_EXCEEDS_ISSUER: "You cannot grant a permission you do not hold.",
  FORBIDDEN: "You do not have permission to do that.",
  VERSION_CONFLICT: "Someone else changed this while you were editing. Your changes were not saved. Copy anything you want to keep, then reload to see their version.",
  RESOURCE_CONFLICT: "That username is already in use.",
  OWNER_REQUIRED: "The workspace must keep at least one active owner.",
  // Delete-user plan v2 (2026-09-24), Slice 3/decision 7 — the DELETE route's own 409s.
  SELF_DELETE: "You cannot delete your own account.",
  USER_IN_TRASH: "This user is in the Trash; restore them first.",
  USERNAME_IN_TRASH: "A user with this username is in the Trash; restore or delete them permanently first.",
});
