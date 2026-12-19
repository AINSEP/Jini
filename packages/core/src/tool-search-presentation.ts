export const DEFAULT_TOOL_SEARCH_LIMIT = 5;

/** Use the authored purpose in discovery, with the legacy description as a fallback. */
export function toolSearchHitText({ purpose, description }: {
  readonly purpose?: string | null | undefined;
  readonly description: string;
}): string {
  return purpose?.trim() || description;
}
