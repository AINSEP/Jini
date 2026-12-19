/** Minimum CLI version with native read blocking and admin-required sandbox locks. */
export const CLAUDE_FILESYSTEM_VERSION_FLOOR = [2, 1, 285] as const;
export const CLAUDE_FILESYSTEM_MINIMUM_VERSION = CLAUDE_FILESYSTEM_VERSION_FLOOR.join('.');
