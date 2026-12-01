/**
 * Pure logic for the folder-path-drop feature: recover the absolute OS path of every FOLDER in a raw
 * drop before any upload expansion. No React, no DOM globals — every DOM-shaped value arrives as a parameter.
 *
 * Why the read has to happen in the capture phase: a bubble-phase drop handler that expands folders
 * (this package's `useFileDropTarget`, via `filesFromDataTransfer`) turns each dropped folder into
 * synthesized per-leaf `File`s through the `FileSystemEntry` API. Those are not the `File`s
 * `dataTransfer.files` handed the page, and a host lookup such as Electron's
 * `webUtils.getPathForFile` resolves `''` for them. So the folder's own path is only recoverable
 * synchronously, off the raw event, before that expansion runs.
 *
 * Consolidated from two identical host copies (a desktop chat pane and a web admin chat dock).
 */
import type { FolderPathDropPort } from './ports.js';

/** `webkitGetAsEntry` is non-standard, so a drag item may not define it at all. */
type DataTransferItemWithEntry = DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null };

/**
 * A pair's folder path, or `undefined` when the item is not a directory or its path is unrecoverable.
 * Chromium hands a dropped folder a file-kind item too; `webkitGetAsEntry().isDirectory` is what
 * tells it apart from a loose file.
 */
function folderPathForItem(item: DataTransferItem, file: File, port: FolderPathDropPort): string | undefined {
  const entry = (item as DataTransferItemWithEntry).webkitGetAsEntry?.();
  if (entry?.isDirectory !== true) return undefined;
  const path = port.getPathForFile(file);
  return path === '' ? undefined : path;
}

/**
 * Recovers the absolute OS path of every FOLDER in a raw drop, in drop order.
 *
 * @param dataTransfer the raw `DragEvent.dataTransfer`, read before any folder expansion.
 * @param port the host's path lookup. Called as a method, so a class-based port keeps its `this`.
 * @returns every recovered folder path; `[]` when nothing dropped was a folder with a recoverable path.
 * @complexity Time: O(n) in the number of dragged items; space: O(n).
 */
export function folderPathsFromDataTransfer({ dataTransfer, port }: { dataTransfer: DataTransfer; port: FolderPathDropPort }, _optional: Record<string, never> = {}): string[] {
  const items = Array.from(dataTransfer.items ?? []);
  const files = Array.from(dataTransfer.files ?? []);
  const paths: string[] = [];
  // Finder includes string items alongside files; only file items advance the file index.
  let fileIndex = 0;
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const file = files[fileIndex];
    fileIndex += 1;
    if (file === undefined) continue;
    const path = folderPathForItem(item, file, port);
    if (path !== undefined) paths.push(path);
  }
  return paths;
}
