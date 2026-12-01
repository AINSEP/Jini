const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,250}$/;
const MAX_COMMIT_MESSAGE_LENGTH = 500;

/** Check branch syntax before the message. Site writers can impose stricter Git ref rules. */
export function commitRefError(
  { branch, commitMessage }: { branch: string | undefined; commitMessage: string },
  { invalidBranch }: { invalidBranch?: (required: { branch: string }) => boolean } = {},
): string | null {
  if (branch !== undefined && (!BRANCH_PATTERN.test(branch) || invalidBranch?.({ branch }))) {
    return `invalid branch name '${branch.slice(0, 60)}'`;
  }
  if (commitMessage.trim() === '' || commitMessage.length > MAX_COMMIT_MESSAGE_LENGTH) {
    return `commitMessage must be 1-${MAX_COMMIT_MESSAGE_LENGTH} characters`;
  }
  return null;
}
