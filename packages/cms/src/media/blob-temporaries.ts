/**
 * @file Removes the temporary files a crash leaves in the local blob tree. A write that fails or
 * finishes removes its own; only a killed process leaves one.
 */
import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { absentWhen, bestEffort } from "@jini-ai/core/errors/idioms";
import { createConsoleLogger, type Logger } from "@jini-ai/core/primitives";

const defaultLogger = createConsoleLogger({ prefix: "media" });

/** Far longer than any single write, so a temporary still being written is never removed. */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

// Exactly the two names the blob store's writers create: `.<uuid>.tmp` (create-only) and
// `.<sha256>.<pid>.<uuid>.tmp` (replace).
const TEMPORARY_NAME = /^\.(?:[0-9a-f]{64}\.\d+\.)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

// `ws/<workspace>/blobs/<shard>`, the layout `computeBlobStorageKey` writes.
const BLOB_TREE: readonly RegExp[] = [/^ws$/, /./, /^blobs$/, /^[0-9a-f]{2}$/];

type Sweep = { directory: string; levels: readonly RegExp[]; staleBefore: number; logger: Pick<Logger, "warn"> };

/**
 * Never follows a symlink and never rejects: a failure is logged and the rest is still swept.
 * @complexity O(entries in the blob tree).
 */
export async function removeStaleBlobTemporaries(
  { rootDir }: { rootDir: string },
  { logger = defaultLogger }: { logger?: Pick<Logger, "warn"> } = {},
): Promise<void> {
  await sweep({ directory: rootDir, levels: BLOB_TREE, staleBefore: Date.now() - STALE_AFTER_MS, logger });
}

async function sweep({ directory, levels, staleBefore, logger }: Sweep): Promise<void> {
  await bestEffort({ step: "Remove stale media temporaries", logger, work: async () => {
    const entries = await absentWhen({ work: () => readdir(directory, { withFileTypes: true }), codes: ["ENOENT"], kinds: [] }) ?? [];
    const [level, ...deeper] = levels;
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (level === undefined) {
        if (entry.isFile() && TEMPORARY_NAME.test(entry.name)) await removeIfStale({ path, staleBefore, logger });
      } else if (entry.isDirectory() && level.test(entry.name)) {
        await sweep({ directory: path, levels: deeper, staleBefore, logger });
      }
    }
  } });
}

async function removeIfStale({ path, staleBefore, logger }: { path: string; staleBefore: number; logger: Pick<Logger, "warn"> }) {
  await bestEffort({ step: "Remove a stale media temporary", logger, work: async () => {
    if ((await lstat(path)).mtimeMs < staleBefore) await unlink(path);
  } });
}
