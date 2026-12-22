/** The refusal shown when a file's folder path is unsafe. */
export const UNSAFE_UPLOAD_PATH_MESSAGE =
  "Attachment folder path must be relative, at most 1024 characters, without '..' segments or control characters.";

/** A file's path inside a dropped folder. It is display data, never a storage path, but it reaches
 * UI and agent text, so it must be relative and stay on one line. */
export function isSafeUploadRelativePath({ path }: { path: string }, _optional: Record<string, never> = {}): boolean {
  if (path === '' || path.length > 1024 || /[\p{Cc}\u2028\u2029]/u.test(path)) return false;
  if (/^(?:[\\/]|[a-z]:[\\/])/i.test(path)) return false;
  return !path.split(/[\\/]/).includes('..');
}
