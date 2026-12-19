/**
 * @module fs
 *
 * Filesystem primitives: containment checks, atomic (temp-then-rename) file
 * copies, best-effort recursive removal, and bounded log-tail reads. All pure
 * filesystem operations with no process, command, or proxy concerns.
 *
 * Keeps private `errorCode` / `errorMessage` copies so it owns no cross-module
 * runtime surface.
 */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** @internal Extract a Node `error.code` as a string, or `null` when the value carries no code. */
function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error == null || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return code == null ? null : String(code);
}

/** @internal Extract a human-readable message from an unknown thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type AtomicCopyFileOptions = {
  overwrite?: boolean;
};

export type AtomicCopyFileResult = {
  bytesCopied: number;
  replaced: boolean;
};

export type RemovePathBestEffortOptions = {
  recursive?: boolean;
};

export type RemovePathBestEffortResult = {
  error?: string;
  removed: boolean;
};

/**
 * Test whether `target` is contained within `root` (or equal to it) after path
 * resolution, guarding against `..` escapes and absolute-path breakouts.
 *
 * @param root - The containing directory.
 * @param target - The path to test for containment.
 * @returns `true` when `target` resolves to `root` or a descendant of it.
 */
export function pathContains({ root, target }: { root: string; target: string }, _optional: Record<string, never> = {}): boolean {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  const rel = relative(resolvedRoot, resolvedTarget);
  // A parent segment escapes the root. Names such as "..cache" are ordinary children.
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** @internal Build an `EEXIST` error for a destination that already exists when overwrite is not allowed. */
function destinationExistsError(destinationPath: string): NodeJS.ErrnoException {
  const error = new Error(`destination already exists: ${destinationPath}`) as NodeJS.ErrnoException;
  error.code = "EEXIST";
  return error;
}

async function publishNewFile(tempPath: string, destination: string): Promise<void> {
  try {
    await link(tempPath, destination);
  } catch (error) {
    const code = errorCode(error);
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EXDEV") throw error;
    // Exclusive creation still protects a competing writer, but readers may see a partial copy.
    await copyFile(tempPath, destination, constants.COPYFILE_EXCL);
  }
}

/**
 * Stage a file beside the destination and publish via rename or hard link, creating
 * parent directories as needed. When linking is unavailable, a create-only copy
 * remains exclusive but may be visible while bytes are being copied.
 * Refuses to clobber an existing destination unless `overwrite` is set; a same-
 * path copy is a no-op that reports the existing size.
 *
 * @param sourcePath - The file to copy from.
 * @param destinationPath - The path to copy to.
 * @param options - `overwrite` to replace an existing destination (default false).
 * @returns The bytes copied and whether an existing file was replaced.
 * @throws `EEXIST` when the destination exists and `overwrite` is not set.
 */
export async function atomicCopyFile(
  { sourcePath, destinationPath }: { sourcePath: string; destinationPath: string },
  options: AtomicCopyFileOptions = {},
): Promise<AtomicCopyFileResult> {
  const source = resolve(sourcePath);
  const destination = resolve(destinationPath);
  if (source === destination) {
    const entry = await stat(destination);
    if (!entry.isFile()) throw new Error(`destination is not a file: ${destination}`);
    return { bytesCopied: entry.size, replaced: true };
  }

  const destinationDir = dirname(destination);
  await mkdir(destinationDir, { recursive: true });
  const existing = await stat(destination).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (existing != null && options.overwrite !== true) {
    throw destinationExistsError(destination);
  }

  const tempPath = join(
    destinationDir,
    `.${basename(destination)}.${process.pid}.${Date.now().toString(36)}.${randomUUID()}.tmp`,
  );
  try {
    await copyFile(source, tempPath);
    const copied = await stat(tempPath);
    if (options.overwrite === true) await rename(tempPath, destination);
    else {
      // The early stat is advisory. Publishing by link wins or fails atomically, even
      // if another writer creates the destination while this copy is being staged.
      await publishNewFile(tempPath, destination);
      await rm(tempPath, { force: true }).catch(() => undefined);
    }
    return { bytesCopied: copied.size, replaced: existing != null };
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Remove a path (recursively by default) without throwing, reporting success or
 * the failure message instead.
 *
 * @param path - The path to remove.
 * @param options - `recursive` to remove directory trees (default true).
 * @returns `{ removed: true }` on success, or `{ removed: false, error }` on failure.
 */
export async function removePathBestEffort(
  { path }: { path: string },
  options: RemovePathBestEffortOptions = {},
): Promise<RemovePathBestEffortResult> {
  try {
    await rm(path, { force: true, recursive: options.recursive ?? true });
    return { removed: true };
  } catch (error) {
    return { error: errorMessage(error), removed: false };
  }
}

/**
 * Read the last `maxLines` non-empty lines of a text file, returning an empty
 * array when the file is missing or unreadable.
 *
 * @param filePath - The file to read.
 * @param maxLines - The maximum number of trailing lines to return (default 80).
 * @returns The trailing non-empty lines (empty array on error).
 */
export async function readLogTail({ filePath }: { filePath: string }, { maxLines = 80 }: { maxLines?: number | undefined } = {}): Promise<string[]> {
  try {
    const payload = await readFile(filePath, "utf8");
    return payload.split(/\r?\n/).filter((line) => line.length > 0).slice(-maxLines);
  } catch {
    return [];
  }
}
