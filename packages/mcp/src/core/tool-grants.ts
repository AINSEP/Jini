/** Share the grant invariant without coupling tool proposals to federation persistence. */
/** The first write grant missing from the tool allowlist, or -1. */
export function firstUnlistedWriteIndex(
  { writeAllowedToolNames, allowedToolNames }: { writeAllowedToolNames: readonly string[]; allowedToolNames: readonly string[] },
  _optional = {},
): number {
  const allowed = new Set(allowedToolNames);
  // A full exposure grant includes every individually named write grant.
  if (allowed.has("*")) return -1;
  return writeAllowedToolNames.findIndex(name => !allowed.has(name));
}


/** A saved write "*" means every allowed tool may write. When the caller narrows the allowed list
 * without restating the write list, the carried write grant narrows with it instead of leaving a
 * pair the write-subset rule refuses.
 * @complexity O(a+w) in bounded tool lists; no effects. */
export function carriedWriteGrants({ allowed, saved }: { allowed: readonly string[]; saved: readonly string[] }, _optional = {}): readonly string[] {
  return saved.includes("*") && !allowed.includes("*") ? allowed : saved;
}
