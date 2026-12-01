/** View selection shared by the modal controller and its tests. */
export interface PreviewModalViewLike {
  id: string;
}

/** Mirrors the origin's `initial` ternary: prefer `initialViewId` when it names a real view, else fall back to the first view, else `''` (no views at all). */
export function resolveInitialViewId<V extends PreviewModalViewLike>(
  { views, initialViewId }: { views: readonly V[]; initialViewId: string | undefined },
  _optional: Record<string, never> = {},
): string {
  if (initialViewId && views.some((v) => v.id === initialViewId)) return initialViewId;
  return views[0]?.id ?? '';
}

/** Look up the active view by id, falling back to the first view (mirrors the origin's `views.find(...) ?? views[0]`). */
export function findActiveView<V extends PreviewModalViewLike>(
  { views, activeId }: { views: readonly V[]; activeId: string },
  _optional: Record<string, never> = {},
): V | undefined {
  return views.find((v) => v.id === activeId) ?? views[0];
}
