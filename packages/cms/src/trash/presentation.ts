import type { TrashItem } from "./ports.js";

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
