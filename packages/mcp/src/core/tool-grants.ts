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

