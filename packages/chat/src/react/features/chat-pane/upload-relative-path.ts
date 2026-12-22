/** The folder path a drop or folder picker recorded on a file, only when it names a folder, so a
 * file dropped on its own uploads exactly as before. */
export function nestedRelativePath({ file }: { file: File }, _optional: Record<string, never> = {}): string | undefined {
  const tagged = file as File & { relativePath?: unknown };
  const path = typeof tagged.relativePath === 'string' ? tagged.relativePath : file.webkitRelativePath;
  return typeof path === 'string' && path.includes('/') ? path : undefined;
}
