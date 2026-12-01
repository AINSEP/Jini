/** The user fields Trash needs to show who deleted an item. */
export interface TrashUserLister {
  list(required: { workspaceId: string }): Promise<readonly { principalId: string; username: string }[]>;
}

/**
 * One bulk user read serves every visible row; callers skip it on empty visible pages.
 * @complexity O(u) time and space for u workspace users, with one repository call.
 */
export async function loadUsernamesByPrincipalId(
  { userRepo, workspaceId }: { userRepo: TrashUserLister; workspaceId: string },
  _optional: Record<string, never> = {},
): Promise<ReadonlyMap<string, string>> {
  const users = await userRepo.list({ workspaceId });
  return new Map(users.map((user) => [user.principalId, user.username]));
}
