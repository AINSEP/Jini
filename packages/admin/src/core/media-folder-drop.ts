import { createConsoleLogger } from '@jini-ai/core/primitives';
type Source = FileSystemEntry | File | null;
type Batch = { files: File[]; errors: string[] };

// Capture all handles synchronously while the drag data store is readable.
function capture(item: DataTransferItem): Source {
  try {
    return item.webkitGetAsEntry?.() ?? item.getAsFile?.() ?? null;
  } catch (error) {
    createConsoleLogger({ prefix: '' }).warn({ message: 'Could not capture dropped entry' }, { error });
    return null;
  }
}

export function mediaFolderDrop(transfer: DataTransfer, { maxEntries = 1000, maxDepth = 16 } = {}): Promise<Batch> | undefined {
  const sources = Array.from(transfer.items ?? []).filter(item => item.kind === 'file').map(capture);
  if (!sources.some(source => source && 'isDirectory' in source && source.isDirectory)) return undefined;
  const result: Batch = { files: [], errors: [] };
  let remaining = maxEntries;
  async function folder(entry: FileSystemDirectoryEntry, depth: number) {
    if (depth >= maxDepth) {
      result.errors.push(`Skipped ${entry.fullPath}: folder depth exceeds ${maxDepth}.`);
      return;
    }
    const reader = entry.createReader();
    while (remaining >= 0) {
      const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!entries.length) break;
      await visit(entries, depth + 1);
    }
  }
  async function read(source: Source, depth: number) {
    if (!source) {
      result.errors.push('Skipped an unreadable dropped item.');
      return;
    }
    if (!('isDirectory' in source)) {
      result.files.push(source);
      return;
    }
    try {
      if (source.isDirectory) await folder(source as FileSystemDirectoryEntry, depth);
      else result.files.push(await new Promise<File>((resolve, reject) => (source as FileSystemFileEntry).file(resolve, reject)));
    } catch (error) {
      createConsoleLogger({ prefix: '' }).warn({ message: 'Could not read dropped entry' }, { error });
      result.errors.push(`Skipped ${source.fullPath}: could not read this item.`);
    }
  }
  async function visit(entries: Source[], depth: number) {
    for (const entry of entries) {
      if (remaining < 0) return;
      remaining -= 1;
      if (remaining < 0) {
        result.errors.push(`Skipped remaining items: limit of ${maxEntries} entries reached.`);
        return;
      }
      await read(entry, depth);
    }
  }
  return visit(sources, 0).then(() => result);
}
