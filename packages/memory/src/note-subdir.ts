/** @module note-subdir
 * Validation of a note store's `optional.subdir`: exactly one literal path segment, never a traversal or
 * rooted path. Pure string/path rules; split out of `note-store.ts` to keep that file under the size limit.
 */
import path from 'node:path';

/** A `optional.subdir` must be exactly one safe, literal path segment — never a traversal or an absolute/rooted path. */
export function assertSafeSubdir({ subdir }: { subdir: string }, _optional: Record<string, never> = {}): void {
  if (typeof subdir !== 'string' || subdir.length === 0 || subdir.length > 128) {
    throw new Error('invalid note store subdir: must be a non-empty string of at most 128 characters');
  }
  if (['.', '..'].includes(subdir)) {
    throw new Error(`invalid note store subdir "${subdir}": must be a single path segment, not "." or ".."`);
  }
  if (subdir.includes('/') || subdir.includes('\\') || subdir.includes('\0')) {
    throw new Error(`invalid note store subdir "${subdir}": must not contain path separators`);
  }
  // Explicit win32 parsing also rejects drive-relative names such as C:foo on POSIX hosts.
  if (path.win32.basename(subdir) !== subdir || path.win32.isAbsolute(subdir)) {
    throw new Error(`invalid note store subdir "${subdir}": must be a single path segment`);
  }
}
