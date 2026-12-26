import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { openConfiguredNodeSqlite, requireSqliteAuthorizer } from "../sqlite/node-sqlite.js";
import { handleSqliteProcess } from "../sql-query/process.js";
import { requireSingleStatement, statementForm } from "../sql-query/statement.js";
import { captureEffects } from "./effects.js";
import { rejectsReplace, writePolicy } from "./policy.js";
import {
  captureSnapshot, databaseFingerprint, openSnapshot, pruneSqliteSnapshots, requireSqliteWriteRuntime, snapshotFile,
} from "./snapshots.js";
import { assertDatabaseCopySpace } from "../sqlite/backup-policy.js";
import type { SqliteWritePreview, SqliteWriteRequest } from "./types.js";

const allowedForms: ReadonlySet<string> = new Set(["INSERT", "UPDATE", "DELETE"]);
type Mutation = Extract<SqliteWriteRequest, { action: "preview" | "write" }>;
type Restore = Extract<SqliteWriteRequest, { action: "preview-restore" | "restore" }>;

function openWrite(request: Mutation): DatabaseSync {
  try {
    const path = pathToFileURL(request.filePath);
    path.searchParams.set("mode", "rw");
    return openConfiguredNodeSqlite(path.href, { enableForeignKeyConstraints: request.foreignKeys, allowExtension: false, defensive: true }, [
      "trusted_schema = OFF",
      "busy_timeout = 150",
    ]);
  } catch {
    throw new Error("Could not open the existing SQLite file for a write transaction.");
  }
}

function startWrite(db: DatabaseSync): void {
  try {
    db.exec("BEGIN IMMEDIATE");
  } catch {
    throw new Error("Could not start a SQLite write transaction. The database is busy or cannot be written.");
  }
}

function writeRefusal(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("constraint failed")) return "a SQLite constraint failed";
  if (message.startsWith("no such table:")) return "the target or source table does not exist in the permitted database";
  if (message.endsWith("may not be modified")) return "the target is a SQLite system or shadow table and may not be modified";
  if (message.startsWith("no such column:")) return "a referenced column could not be resolved";
  return "SQLite could not prepare or execute the mutation";
}

function runStatement(db: DatabaseSync, request: Mutation, capture: ReturnType<typeof captureEffects>, authorization: ReturnType<ReturnType<typeof writePolicy>["install"]>): void {
  try {
    const stmt = db.prepare(request.sql);
    if (!authorization.hasMutation()) throw new Error("SQL refused because SQLite did not authorize a mutation.");
    requireSingleStatement(request.sql, stmt.sourceSQL, { allowTrailingComments: false });
    // run() steps through the statement without returning unredacted RETURNING values.
    stmt.run();
  } catch (error) {
    if (capture.limitReached()) throw new Error(`SQLite write refused because it exceeds the ${request.maxRows} changed-row limit.`);
    if (error instanceof Error && error.message.startsWith("SQL refused because")) throw error;
    throw new Error(`SQL refused because ${authorization.refusal() ?? writeRefusal(error)}.`);
  } finally {
    db.setAuthorizer(null);
  }
}

function executeMutation(db: DatabaseSync, request: Mutation, before: string): SqliteWritePreview {
  const policy = writePolicy(db, request);
  const capture = captureEffects(db, policy.tables, request);
  runStatement(db, request, capture, policy.install(capture));
  if (!db.isTransaction) throw new Error("SQLite write refused because the statement ended the transaction.");
  if (request.foreignKeys && db.prepare("PRAGMA main.foreign_key_check").get()) {
    throw new Error("SQLite write refused because a foreign key verification failed.");
  }
  const changes = db.prepare("SELECT changes() AS direct, total_changes() AS total").get();
  const { effect, fingerprint } = capture.finish(Number(changes?.direct), Number(changes?.total));
  const binding = createHash("sha256").update(JSON.stringify([request.sql, before, effect, fingerprint])).digest("hex");
  return { before, binding, effect };
}

async function saveRecovery(request: SqliteWriteRequest, id: string): Promise<void> {
  try {
    await captureSnapshot(request, id);
  } catch {
    throw new Error("Could not save a verified SQLite recovery snapshot. The change was refused.");
  }
}

async function applyMutation(db: DatabaseSync, request: Extract<Mutation, { action: "write" }>, before: string) {
  if (before !== request.preview.before) throw new Error("The SQLite database changed since preview. Request a new approval.");
  await saveRecovery(request, request.snapshotId);
  let result: SqliteWritePreview;
  try {
    result = executeMutation(db, request, before);
    if (result.binding !== request.preview.binding) throw new Error("The SQLite write effect changed since preview. Request a new approval.");
  } catch (error) {
    await rm(snapshotFile(request, request.snapshotId), { force: true }).catch(() => undefined);
    throw error;
  }
  try {
    await pruneSqliteSnapshots(request, request.snapshotId);
  } catch {
    throw new Error("Could not enforce SQLite recovery snapshot retention. The change was refused.");
  }
  db.exec("COMMIT");
  const { tables, directRows, indirectRows } = result.effect;
  return { snapshotId: request.snapshotId, effect: { tables, directRows, indirectRows } };
}

async function mutation(request: Mutation) {
  if (!allowedForms.has(statementForm(request.sql) ?? "")) throw new Error("SQL refused because only INSERT, UPDATE or DELETE is permitted.");
  if (rejectsReplace(request.sql)) throw new Error("SQL refused because the REPLACE conflict strategy does not provide complete row counts.");
  const db = openWrite(request);
  try {
    startWrite(db);
    const before = databaseFingerprint(db, request.maxDatabaseBytes);
    if (request.action === "preview") return executeMutation(db, request, before);
    return await applyMutation(db, request, before);
  } finally {
    // Closing an open transaction rolls it back, including every dry run.
    db.close();
  }
}

function currentFingerprint(request: Restore): string {
  const current = openConfiguredNodeSqlite(request.filePath, { readOnly: true }, ["trusted_schema = OFF"]);
  try {
    current.exec("BEGIN");
    return databaseFingerprint(current, request.maxDatabaseBytes);
  } finally {
    current.close();
  }
}

async function restore(request: Restore) {
  const source = await openSnapshot(request, request.targetId);
  try {
    source.exec("BEGIN");
    const snapshot = databaseFingerprint(source, request.maxDatabaseBytes);
    const current = currentFingerprint(request);
    if (request.action === "preview-restore") return { snapshot, current };
    if (snapshot !== request.preview.snapshot || current !== request.preview.current) {
      throw new Error("The SQLite database or restore snapshot changed since preview. Request a new approval.");
    }
    await saveRecovery(request, request.snapshotId);
    await assertDatabaseCopySpace({ sourcePath: source.location()!, destinationPath: request.filePath });
    // The host keeps all live connections closed until this SQLite backup
    // transaction completes. The SQLite pager owns the replacement and its sidecars.
    await requireSqliteAuthorizer().backup(source, request.filePath);
  } finally {
    source.close();
  }
  const receipt = { snapshotId: request.snapshotId, restored: request.targetId };
  try {
    await pruneSqliteSnapshots(request, receipt.snapshotId);
    return receipt;
  } catch {
    return { ...receipt, retentionWarning: "Restore succeeded, but older snapshots could not be pruned." };
  }
}

handleSqliteProcess(async (request: SqliteWriteRequest) => {
  requireSqliteWriteRuntime();
  if (request.action === "preview" || request.action === "write") return mutation(request);
  try {
    return await restore(request);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("The SQLite ")) throw error;
    throw new Error("Could not complete SQLite restore. Check the database and snapshot storage before retrying.");
  }
});
