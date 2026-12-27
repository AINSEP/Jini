import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { assertDatabaseCopySpace } from "../sqlite/backup-policy.js";
import { listMigrationCopies } from "../sqlite/copy-coordinator.js";
import { openConfiguredNodeSqlite, requireSqliteAuthorizer } from "../sqlite/node-sqlite.js";

export interface SqliteSnapshotOptions {
  readonly filePath: string;
  readonly directory: string;
  readonly keepCount: number;
  readonly keepBytes: number;
  readonly maxDatabaseBytes: number;
}

const snapshotIdPattern = /^\d{13}-[0-9a-f]{32}$/;

export function assertSnapshotId(id: string): void {
  if (typeof id !== "string" || !snapshotIdPattern.test(id)) throw new Error("Provide a valid SQLite snapshot ID.");
}

export function snapshotFile(options: SqliteSnapshotOptions, id: string): string {
  assertSnapshotId(id);
  return join(options.directory, `${id}.sqlite`);
}

export async function cleanPendingSnapshot(options: SqliteSnapshotOptions, id: string): Promise<void> {
  const pending = snapshotFile(options, id) + ".pending";
  await Promise.allSettled(["", "-journal", "-wal", "-shm"].map(suffix => fs.rm(pending + suffix, { force: true })));
}

export async function openSnapshot(options: SqliteSnapshotOptions, id: string): Promise<DatabaseSync> {
  const path = snapshotFile(options, id);
  const file = await fs.lstat(path).catch(() => undefined);
  if (!file?.isFile()) throw new Error("The SQLite snapshot is unavailable or has been pruned.");
  return openConfiguredNodeSqlite(path, { readOnly: true }, ["trusted_schema = OFF"]);
}

function serializeDatabase(db: DatabaseSync): Uint8Array {
  // The Node 24.x typings in some installations lag this patched runtime method.
  return (db as DatabaseSync & { serialize(): Uint8Array }).serialize();
}

export function requireSqliteWriteRuntime(): void {
  const { DatabaseSync: Database, backup } = requireSqliteAuthorizer();
  const prototype = Database.prototype as DatabaseSync & { serialize?: () => Uint8Array };
  if (typeof prototype.serialize !== "function" || typeof backup !== "function") {
    throw new Error("SQLite writes require node:sqlite DatabaseSync.serialize and the SQLite backup API.");
  }
}

export function databaseFingerprint(db: DatabaseSync, maxBytes: number): string {
  const pages = Number(db.prepare("PRAGMA main.page_count").get()?.page_count);
  const pageSize = Number(db.prepare("PRAGMA main.page_size").get()?.page_size);
  if (pages * pageSize > maxBytes) throw new Error("The database exceeds the configured SQLite fingerprint byte limit.");
  return createHash("sha256").update(serializeDatabase(db)).digest("hex");
}

export async function captureSnapshot(options: SqliteSnapshotOptions, id: string): Promise<void> {
  const { backup } = requireSqliteAuthorizer();
  const destination = snapshotFile(options, id);
  const pending = destination + ".pending";
  await fs.mkdir(options.directory, { recursive: true, mode: 0o700 });
  await assertDatabaseCopySpace({ sourcePath: options.filePath, destinationPath: pending });
  const file = await fs.open(pending, "wx", 0o600);
  await file.close();
  try {
    // Read the committed snapshot on a second connection. BEGIN IMMEDIATE on the
    // writer keeps other writers out without blocking this SQLite reader.
    const source = openConfiguredNodeSqlite(options.filePath, { readOnly: true }, ["trusted_schema = OFF"]);
    try {
      await backup(source, pending);
    } finally {
      source.close();
    }
    const copy = openConfiguredNodeSqlite(pending, {}, ["trusted_schema = OFF", "journal_mode = DELETE"]);
    try {
      if (copy.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw new Error("The SQLite snapshot did not pass verification.");
    } finally {
      copy.close();
    }
    const completed = await fs.stat(pending);
    if (completed.size > options.keepBytes) throw new Error("The SQLite snapshot exceeds the configured retention byte limit.");
    await fs.rename(pending, destination);
  } catch (error) {
    await cleanPendingSnapshot(options, id);
    throw error;
  }
}

export async function pruneSqliteSnapshots(options: SqliteSnapshotOptions, currentId: string): Promise<void> {
  const current = snapshotFile(options, currentId);
  const copies = await listMigrationCopies({
    opsDir: options.directory,
    fs,
    recognizeTimestamp: (name) => {
      const id = name.slice(0, -".sqlite".length);
      return name.endsWith(".sqlite") && snapshotIdPattern.test(id) ? Number(id.slice(0, 13)) : null;
    },
  });
  const latest = copies.find(({ filePath }) => filePath === current);
  if (!latest) throw new Error("The verified SQLite snapshot disappeared before retention.");
  let count = 1;
  let bytes = latest.bytes;
  for (const copy of copies) {
    if (copy === latest) continue;
    if (count >= options.keepCount || bytes + copy.bytes > options.keepBytes) {
      await fs.rm(copy.filePath, { force: true });
    } else {
      count++;
      bytes += copy.bytes;
    }
  }
}
