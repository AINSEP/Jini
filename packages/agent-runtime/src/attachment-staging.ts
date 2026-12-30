import { createHash } from 'node:crypto';
import { readlinkSync } from 'node:fs';
import { lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

const extensions: ReadonlyMap<string, string> = new Map([
  ['image/png', '.png'], ['image/jpeg', '.jpg'], ['image/webp', '.webp'],
  ['image/gif', '.gif'], ['application/pdf', '.pdf'], ['text/plain', '.txt'],
  ['text/csv', '.csv'], ['application/json', '.json'],
]);

const PREFIX = 'jini-attachments-';
/** `<prefix><scope>-<pid>-<six mkdtemp characters>`: what only this module creates. */
const OWNED_FOLDER = /^jini-attachments-([0-9a-f]{8})-([1-9]\d{0,9})-[A-Za-z0-9]{6}$/;
/** A CLI can outlive a killed host and still be reading, so a dead owner alone is not enough. */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** The process-id space a pid belongs to: a temp directory shared between hosts or containers holds
 * folders whose owners cannot be looked up from here, and those are left alone. @complexity O(1). */
function processScope(): string {
  let namespace = '';
  try { namespace = readlinkSync('/proc/self/ns/pid'); }
  // Only Linux has pid namespaces; elsewhere the host name alone identifies the pid space.
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') namespace = 'unreadable'; }
  return createHash('sha256').update(`${hostname()}\n${namespace}`).digest('hex').slice(0, 8);
}

/** Signal 0 only asks; anything but "no such process" counts as running. @complexity O(1). */
function mayBeRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

async function isStale({ path, pid }: { path: string; pid: number }): Promise<boolean> {
  if (pid === process.pid || mayBeRunning(pid)) return false;
  // lstat, never stat: a link with a matching name is somebody else's and is not followed.
  const entry = await lstat(path);
  const ownUser = process.getuid === undefined || entry.uid === process.getuid();
  return entry.isDirectory() && ownUser && Date.now() - entry.mtimeMs >= STALE_AFTER_MS;
}

export interface SweptCliAttachments {
  readonly removed: string[];
  /** Folders (or the directory itself) that could not be examined or removed. */
  readonly failures: unknown[];
}

/** Removes `name` if it is a stale folder of this module's, and returns the paths removed. */
async function sweepEntry({ directory, name, scope }: { directory: string; name: string; scope: string }): Promise<string[]> {
  const owned = OWNED_FOLDER.exec(name);
  if (owned?.[1] !== scope) return [];
  const path = join(directory, name);
  if (!await isStale({ path, pid: Number(owned[2]) })) return [];
  await rm(path, { recursive: true, force: true });
  return [path];
}

/**
 * Removes attachment folders that a killed process left in `directory`. A folder goes only when its
 * name shows this module created it on this host, its owner process has exited, it belongs to this
 * user and it is at least a day old. Links are never followed. Call at host startup; staging also
 * does it before each new folder. Never throws.
 * @complexity O(n) in the directory's entry count.
 */
export async function sweepStaleCliAttachments(
  _required: Record<string, never> = {},
  { directory = tmpdir() }: { directory?: string } = {},
): Promise<SweptCliAttachments> {
  const removed: string[] = [];
  const failures: unknown[] = [];
  try {
    const scope = processScope();
    for (const name of await readdir(directory)) {
      try {
        removed.push(...await sweepEntry({ directory, name, scope }));
      } catch (error) {
        failures.push(error);
      }
    }
  } catch (error) {
    failures.push(error);
  }
  return { removed, failures };
}

/** Stage binary attachments for a local CLI. Keep the handle alive until the CLI has finished. */
export async function stageCliAttachments({ attachments }: {
  attachments: readonly { bytes: Uint8Array; mime: string }[];
}, { directory = tmpdir() }: { directory?: string } = {}) {
  // Leftovers never block staging: the sweep collects its own failures instead of throwing.
  await sweepStaleCliAttachments({}, { directory });
  const stagingDirectory = await mkdtemp(join(directory, `${PREFIX}${processScope()}-${process.pid}-`));
  const dispose = () => rm(stagingDirectory, { recursive: true, force: true });
  const files: { path: string; mime: string }[] = [];
  try {
    for (const { bytes, mime } of attachments) {
      // Use generated names and a fixed extension mapping so MIME cannot supply a path.
      const path = join(stagingDirectory, `attachment-${files.length + 1}${extensions.get(mime.toLowerCase()) ?? '.bin'}`);
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
      files.push({ path, mime });
    }
    return { files, dispose, [Symbol.asyncDispose]: dispose };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      // Preserve both errors when a staging failure also leaves files requiring cleanup.
      throw new AggregateError([error, cleanupError], 'Attachment staging and cleanup failed.', { cause: error });
    }
    throw error;
  }
}
