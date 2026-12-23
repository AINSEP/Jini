import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface WritableTreePort {
  lstatSync: (entry: string) => Pick<fs.Stats, 'mode' | 'isSymbolicLink' | 'isDirectory'>;
  chmodSync: (entry: string, mode: number) => void;
  readdirSync: (entry: string) => string[];
}
/** Immutable plugin packages need owner-write permission before unlinking their contents.
 * Never follow links: a website may link to files outside the directory authorized for deletion. */
export function makeDirectoryTreeWritable(
  { root }: { root: string },
  { files = fs }: { files?: WritableTreePort } = {},
): void {
  let stat: ReturnType<WritableTreePort['lstatSync']>;
  try { stat = files.lstatSync(root); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink()) return;
  files.chmodSync(root, stat.mode | 0o200);
  if (stat.isDirectory()) {
    for (const child of files.readdirSync(root)) makeDirectoryTreeWritable({ root: path.join(root, child) }, { files });
  }
}
type TreeStat = Pick<fs.Stats, 'mode' | 'isSymbolicLink' | 'isDirectory'>;
interface TreeOps {
  lstat: (entry: string) => Promise<TreeStat>;
  chmod: (entry: string, mode: number) => Promise<void>;
  readdir: (entry: string) => Promise<string[]>;
}
/** The default is asynchronous so a large tree does not hold the caller's event loop. An injected
 * synchronous port keeps working. */
function treeOps(files: WritableTreePort | undefined): TreeOps {
  if (!files) return { lstat: (entry) => fsp.lstat(entry), chmod: (entry, mode) => fsp.chmod(entry, mode), readdir: (entry) => fsp.readdir(entry) };
  return {
    lstat: async (entry) => files.lstatSync(entry),
    chmod: async (entry, mode) => files.chmodSync(entry, mode),
    readdir: async (entry) => files.readdirSync(entry),
  };
}
async function lstatIfPresent(entry: string, ops: TreeOps): Promise<TreeStat | undefined> {
  try { return await ops.lstat(entry); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
/** {@link makeDirectoryTreeWritable} without blocking; same rule that links are never followed. */
async function makeTreeWritableAsync(root: string, ops: TreeOps): Promise<void> {
  const stat = await lstatIfPresent(root, ops);
  if (!stat || stat.isSymbolicLink()) return;
  await ops.chmod(root, stat.mode | 0o200);
  if (!stat.isDirectory()) return;
  for (const child of await ops.readdir(root)) await makeTreeWritableAsync(path.join(root, child), ops);
}
export async function removeDirectoryTree(
  { root }: { root: string },
  { files, remove = (entry: string) => fsp.rm(entry, { recursive: true, force: true }) }:
    { files?: WritableTreePort; remove?: (entry: string) => Promise<void> } = {},
): Promise<void> {
  await makeTreeWritableAsync(root, treeOps(files));
  await remove(root);
}
