/**
 * @file The one way an activation record reaches the disk. `activation.ts` holds the lock, builds the
 * document and explains the whole protocol.
 *
 * Writers never rewrite what they could not read: a caller builds its document from a strict read
 * inside the same locked turn, so an unreadable decision is never replaced by a guess.
 *
 * Failure modes: a power loss must not publish an empty file, and a holder whose lock was judged
 * stale must not publish at all. The check and the rename are two steps, so that gap is narrow, not
 * closed.
 */
import path from "node:path";
import type { HeldFileLock } from "@jini-ai/core/contracts/runtime";
import type { AgentPluginLifecyclePorts } from "./ports.js";

/**
 * Commits the raw bag with temp-write, fsync, lock re-check, rename, then a best-effort directory
 * fsync. Callers must already hold the activation lock.
 */
export function createAtomicActivationWriter(ports: Pick<AgentPluginLifecyclePorts, "filesystem" | "ids" | "process">) {
  const randomUUID = () => ports.ids.newId();
  const open = ports.filesystem.open.bind(ports.filesystem);
  const rename = ports.filesystem.rename.bind(ports.filesystem);
  const rm = ports.filesystem.rm.bind(ports.filesystem);

  /**
   * Best-effort fsync of a directory, so a rename that just landed in it survives a power loss rather
   * than leaving a 0-byte or missing `activations.json` on the next boot (R5). Skipped entirely on
   * win32, where a directory cannot be opened for this. Every failure is swallowed: the rename has
   * already landed by the time this runs, so surfacing a failure here would tell the caller its write
   * did not succeed when it did.
   * @complexity One open, one fsync, one close.
   */
  async function syncDirectoryBestEffort(dir: string): Promise<void> {
    if (ports.process.platform === "win32") return;
    try {
      const handle = await open(dir, "r");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch {

    }
  }

  /**
   * Write-temp-then-`rename`, so a concurrent reader sees either the whole previous file or the whole
   * new one and never a truncated JSON document. Same discipline `install.ts`'s `publish()` uses for
   * a package tree, applied to a single small file.
   *
   * Writes both records; every caller builds its document from a strict read (this file's header,
   * "Writers never rewrite what they could not read").
   *
   * Durability: the temp file is fsync'd before the rename, and the workspace
   * directory is best-effort fsync'd after — see this file's header and `syncDirectoryBestEffort`'s
   * own doc for why a power loss must never leave a 0-byte `activations.json` behind.
   *
   * `lock.assertHeld()` runs immediately before the rename — the fail-closed check that stops a
   * holder who stalled past the stale threshold from committing after another process already judged
   * it stale (this file's header, "failure modes").
   *
   * @throws {FileLockLostError} `lock` no longer owns the cross-process lock; `lockedActivationsWrite`
   * maps this to {@link AgentPluginActivationsBusyError}.
   * @complexity One open, one write, one fsync, one rename, one best-effort directory fsync.
   */
  return async function writeDocumentAtomically(
    { workspaceRoot, filename, document, lock }: { readonly workspaceRoot: string; readonly filename: string; readonly document: unknown; readonly lock: HeldFileLock },
  ): Promise<void> {
    const finalPath = path.join(workspaceRoot, filename);
    const tempPath = `${finalPath}.tmp-${ports.process.pid}-${randomUUID()}`;
    try {
      /**
       * Best-effort only — see this function's own doc.
       */
      const handle = await open(tempPath, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(document, null, 2)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await lock.assertHeld({});
      await rename(tempPath, finalPath);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
    await syncDirectoryBestEffort(workspaceRoot);
  };
}
