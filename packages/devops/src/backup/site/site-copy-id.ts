import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { errorCodeOf } from "@jini-ai/core/primitives";

const identityFile = ".site-copy-id";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isSiteCopyId(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && uuid.test(value);
}

async function readIdentity(file: string): Promise<string> {
  // The marker is local metadata. A link or a special file cannot stand in for it.
  if (!(await lstat(file)).isFile()) throw new Error("Invalid site copy identity file.");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Invalid site copy identity file.");
    const bytes = Buffer.alloc(37);
    const { bytesRead } = await handle.read(bytes);
    const value = bytes.toString("utf8", 0, bytesRead);
    if (!isSiteCopyId(value)) throw new Error("Invalid site copy identity.");
    return value;
  } finally {
    await handle.close();
  }
}

/** Read the portable copy identity. Older sites can lack one until their first share. */
export async function readSiteCopyId({ directory }: { directory: string }): Promise<string | undefined> {
  try {
    return await readIdentity(join(directory, identityFile));
  } catch (error) {
    // Missing metadata is the only case eligible for first-time allocation.
    if (errorCodeOf({ error }) === "ENOENT") return undefined;
    throw error;
  }
}

async function publishIdentity(destination: string, candidate: string): Promise<void> {
  const temporary = destination + ".tmp-" + randomUUID();
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(candidate);
      await handle.sync();
    } finally {
      await handle.close();
    }
    // A hard link publishes complete bytes and leaves the winner's identity intact when two exports race.
    await link(temporary, destination);
  } catch (error) {
    if (errorCodeOf({ error }) !== "EEXIST") throw error;
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Allocate on first share or preserve the declared lineage during a new-site restore. */
export async function ensureSiteCopyId(
  { directory }: { directory: string },
  { importedId }: { importedId?: string | undefined } = {},
): Promise<string> {
  if (importedId !== undefined && !isSiteCopyId(importedId)) throw new Error("Invalid imported site copy identity.");
  const destination = join(directory, identityFile);
  const present = await readSiteCopyId({ directory });
  // Older sites have no marker yet. Concurrent exporters read the winner below.
  if (present === undefined) await publishIdentity(destination, importedId ?? randomUUID());
  const id = present ?? await readIdentity(destination);
  // A restore must never reassign an existing directory to another copy lineage.
  if (importedId !== undefined && id !== importedId) throw new Error("Site copy identity already belongs to a different lineage.");
  return id;
}
