/** Shared location comparisons for backup and source control; provider loading stays separate. */
/** Find the folder or ancestor that has provider-defined reserved semantics, ignoring case. */
export function findReservedPath(required: { folder: string }, optional: { reservedPaths?: readonly string[] } = {}): string | undefined {
  const lower = required.folder.toLowerCase();
  return optional.reservedPaths?.find(reserved => lower === reserved.toLowerCase() || lower.startsWith(`${reserved.toLowerCase()}/`));
}
/** URL origin or undefined for malformed URLs. */
export function originOf(required: { url: string }, _optional: Record<string, never> = {}): string | undefined {
  try { return new URL(required.url).origin; } catch { return undefined; }
}
