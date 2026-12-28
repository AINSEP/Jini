import type { TrashItem, TrashPort } from "./ports.js";

/** The workspace-scoped user read needed for Trash actor labels. */
export interface TrashUserLister {
  list(required: { workspaceId: string }): Promise<readonly { principalId: string; username: string }[]>;
}

/** One bulk user read after visibility filtering; empty visible pages need no labels.
 * @complexity O(u) workspace users, once per nonempty page rather than one read per item. */
export async function loadTrashUsernames(
  { userRepo, workspaceId, items }: { userRepo: TrashUserLister; workspaceId: string; items: readonly TrashItem[] },
  _optional: Record<string, never> = {},
): Promise<ReadonlyMap<string, string>> {
  if (items.length === 0) return new Map<string, string>();
  const users = await userRepo.list({ workspaceId });
  return new Map(users.map((user) => [user.principalId, user.username]));
}

type TrashList = TrashPort["list"];
export type TrashVisibilityFilter = (input: {
  principalId: string;
  items: readonly TrashItem[];
}) => Promise<readonly TrashItem[]>;

/** Advance over hidden storage pages while retaining the original keyset and per-row policy.
 * @complexity O(n) over rows scanned, with storage and authorization work batched per page. */
export async function listVisibleTrashPage(
  { trash, query, principalId, filterVisible }: {
    trash: Pick<TrashPort, "list">;
    query: Parameters<TrashList>[0];
    principalId: string;
    filterVisible: TrashVisibilityFilter;
  },
  { filter, signal }: { filter: Parameters<TrashList>[1]; signal: AbortSignal | undefined },
): Promise<{ items: readonly TrashItem[]; nextCursor: string | null }> {
  let current = filter;
  const visited = new Set([filter?.cursor ?? null]);
  for (;;) {
    signal?.throwIfAborted();
    const page = await trash.list(query, current);
    signal?.throwIfAborted();
    const items = await filterVisible({ principalId, items: page.items });
    const { nextCursor } = page;
    // A short storage page with a continuation may be an adapter's own scan boundary.
    // Return it to the caller, and never follow a cursor an adapter has already returned.
    if (items.length > 0 || nextCursor === null || page.items.length < query.limit || visited.has(nextCursor)) {
      return { items, nextCursor };
    }
    visited.add(nextCursor);
    current = { ...current, cursor: nextCursor };
  }
}
